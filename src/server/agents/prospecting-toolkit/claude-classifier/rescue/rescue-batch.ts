/**
 * Agente 1 · Rescate con Claude — orquestación de un lote (dependencias inyectadas).
 *
 * Corre en segundo plano al terminar una búsqueda del asistente:
 *  1. «Candidatos por revisar» a los que les falta sector o tamaño;
 *  2. «Descartadas» por falta de datos (y, con el buscador encendido, sin dominio).
 * Respeta la configuración igual que el clasificador (modelo de Configuración → IA,
 * cuota de Anthropic) y registra cada llamada en `provider_usage_logs`.
 */

import { CLASSIFIABLE_FAILED_CONDITIONS, type ClassifiableCandidateRow } from '../classification-metadata';
import { buildClassifierUsageLog, type ActiveAnthropicModel } from '../classify-batch-candidates';
import type {
  ClassifierCatalogIndustry,
  ClassifierCompanyInput,
  CompanyClassificationResult,
} from '../types';
import type { DuplicateCheckInput } from '../../types';
import type { DomainFinderInput, DomainFinderOutcome } from '../domain-finder';
import type { LogProviderUsageInput } from '@/modules/usage-tracking/types';
import type { SendToReviewOrigin } from '@/modules/prospect-discards/send-to-review-core';
import {
  buildDomainFinderInput,
  buildDomainSearchStaysEvidence,
  buildDomainSearchUsageLog,
  buildFoundEvidence,
  buildFoundWebsiteColumns,
  buildUnverifiedHintWebsiteVerification,
  CLAUDE_DOMAIN_SEARCH_EVIDENCE_KEY,
  dispositionDisplayName,
  isAccountLevelModelError,
  readFoundWebsite,
  unverifiedWebsiteHint,
  dispositionTaxId,
  OFFICIAL_NAME_COUNTRIES,
  officialTradeNameWebsite,
  previousClaimedUrl,
  registryFirstWordWebsite,
  reusablePriorDomainSearch,
  DOMAIN_SEARCH_REASON_CODE,
  PARENT_GROUP_WEBSITE_KEY,
  parentGroupWebsite,
  type DomainDuplicateCheck,
  type RecentDomainSearch,
  type FoundWebsite,
  type ParentGroupWebsite,
  type PriorDomainSearchRow,
} from './domain-search';
import {
  decideRescue,
  DEFAULT_ICP_MIN_EMPLOYEES,
  storedSmallSizeDiscard,
  reassignAsSectorDiscard,
  viableInOtherIndustry,
  type RescueDecision,
} from './rescue-decision';
import { BANKED_MARKER, buildDispositionBankItem } from './rescue-bank';
import { resolveMacroIndustryKey } from '@/modules/macro-industry-catalog/macro-industry-resolution';
import type { CompanyBankDepositItem } from '@/server/prospect-batches/company-bank/company-bank-types';
import { isSizeUnfiltered, officialSizeSignal, type OfficialSizeSignal } from './official-size-signal';
import { resolveRequestedMinEmployees } from '../../requested-min-employees';
import {
  lookUpRescueOfficialIdentity,
  withRescueOfficialIdentity,
  type RescueOfficialIdentityResolver,
} from './rescue-official-identity';
import {
  buildCandidateRescuePatch,
  withClaudeSizeLabel,
  buildRescueInProgress,
  buildStoredSmallSizeDiscardPatch,
  CLAUDE_RESCUE_METADATA_KEY,
  rescueStillPending,
  retryAttemptsOf,
  withRetryAttempt,
  type CandidateRescuePatch,
} from './rescue-patch';
import {
  buildStoredReassignCandidatePatch,
  buildStoredReassignDispositionOrigin,
  decideStoredReassignment,
  icpGatePassed,
} from './reassign-stored';
import {
  buildDispositionAdmissionOrigin,
  buildDispositionReassignOrigin,
  buildDispositionInProgressEvidence,
  buildDispositionStaysEvidence,
  dispositionToCompanyInput,
  needsDispositionRescue,
  OFFICIAL_SIZE_RULE_MARKER,
  type RescuableDispositionRow,
  PROVIDER_SIZE_REASON_CODE,
  BANK_WITH_FOUND_WEB_FIX,
  bankAttemptsOf,
} from './rescue-dispositions';
import { institutionWebMatchesName } from './institution-web-name-match';
import {
  buildCandidateWebsiteNotFoundMetadata,
  candidateAsDomainSearchRow,
  candidateClaimedWebsiteHint,
  candidateLacksWebsite,
  candidateWebsiteSearchPending,
  isUncompletedImport,
  restoreRescueMarker,
} from './candidate-website-search';

/**
 * Empresas a la vez. 6 (antes 4) por decisión de la dueña (06-10): en Chile ×
 * Salud y Chile × Tecnología el rescate en segundo plano sólo alcanzaba ~15 de 50
 * dentro del tiempo de la búsqueda. Cada empresa espera sobre todo a la red
 * (búsqueda web de Claude, descarga de páginas); sin 429 de Anthropic medidos con 4.
 */
export const RESCUE_CONCURRENCY = 6;
/** Empresas por corrida en segundo plano (el resto queda para la próxima). */
export const RESCUE_MAX_COMPANIES_PER_RUN = 60;
/** Después de esto no se empieza ninguna empresa nueva (cabe en 300 s de Vercel). */
export const RESCUE_RUN_DEADLINE_MS = 200_000;
/**
 * AUDIT-A1-WS7 — margen sobre el plazo para empezar: ninguna empresa en curso pasa
 * de `deadlineMs + RESCUE_COMPANY_GRACE_MS` (con el plazo por defecto, 260 s).
 */
export const RESCUE_COMPANY_GRACE_MS = 60_000;
/**
 * AUDIT-A1-WS7 — tope de gasto del rescate de UN lote, acumulado entre corridas.
 * Dueña 14-11: US$3 → US$5, para que la IA alcance a revisar también el tamaño de las
 * que el proveedor dejó fuera por pequeñas (Chile × Agroindustria: 75 de Lusha).
 */
export const RESCUE_BATCH_MAX_COST_USD = 5;
/**
 * 21-10 — búsquedas PAGADAS del sitio oficial (`company_domain_search`) por lote,
 * acumuladas entre corridas. Prod oct-2026: lotes con meta 5 pagaron decenas de
 * búsquedas (US$77 de US$178 del Agente 1). Las filas van por tamaño oficial (mayor
 * primero); las que pasan del tope se quedan en Descartadas sin gasto. Dueña 16-11:
 * 15 → 40, para rescatar lo más posible (Tottus y otras 16 quedaron sin buscar). Cada
 * búsqueda cuesta ~US$0,03 y el tope de gasto del lote (US$5) sigue mandando.
 */
export const RESCUE_BATCH_MAX_DOMAIN_SEARCHES = 40;

export type RescueBatchDeps = {
  resolveActiveModel: () => Promise<ActiveAnthropicModel | { error: string }>;
  checkQuota: () => Promise<{ allowed: boolean }>;
  loadCatalog: () => Promise<ClassifierCatalogIndustry[]>;
  loadReviewCandidates: (batchId: string) => Promise<ClassifiableCandidateRow[]>;
  loadDispositions: (batchId: string) => Promise<RescuableDispositionRow[]>;
  /** Macroindustria PEDIDA en la búsqueda (`prospect_batches.metadata.industry_id`). */
  loadBatchIndustryId: (batchId: string) => Promise<string | null>;
  /** FEEDBACK 24-11 — criterio libre del lote (`metadata.additional_criteria`), para el tamaño pedido. */
  loadBatchAdditionalCriteria?: (batchId: string) => Promise<string | null>;
  /**
   * ¿Claude buscó empresas en este lote (`metadata.claude_company_search`)? Esas filas no
   * traen completitud: se revisan también (AGENT1-CLAUDE-COMPANY-SEARCH-AUTO-1).
   */
  loadBatchHasClaudeCompanySearch?: (batchId: string) => Promise<boolean>;
  /**
   * AGENT1-CORPORATE-TREE-8 — las webs del GRUPO de un lote del árbol (la de la empresa de
   * partida y las que comparten varias filiales). `[]` = no es un lote del árbol.
   */
  loadBatchGroupDomains?: (batchId: string) => Promise<string[]>;
  /**
   * Prod 24-11 — ¿el lote es de la búsqueda en árbol? Aunque no tenga webs del grupo (la
   * empresa de partida sin web): ahí no hay sector pedido. Ausente o falla = se usa lo de arriba.
   */
  loadBatchIsCorporateTree?: (batchId: string) => Promise<boolean>;
  /**
   * AUDIT-A1-WS7 — lo ya gastado en Claude por el rescate de ESTE lote, sumando
   * todas las corridas (botón, vueltas encadenadas, revisión en línea). `null` = no se
   * pudo leer (fail-open: se usa sólo el gasto de esta corrida). Antes el tope de
   * US$3 se reiniciaba en cada cadena.
   */
  loadBatchRescueSpentUsd?: (batchId: string) => Promise<number | null>;
  /**
   * 21-10 — búsquedas del sitio oficial ya PAGADAS en este lote (todas las corridas).
   * `null` = no se pudo leer: cuentan sólo las de esta corrida.
   */
  loadBatchDomainSearchCount?: (batchId: string) => Promise<number | null>;
  classify: (
    company: ClassifierCompanyInput,
    catalog: readonly ClassifierCatalogIndustry[],
    active: ActiveAnthropicModel,
    /** AUDIT-A1-WS7 — `deadlineAtMs`: instante en que la empresa tiene que haber terminado. */
    options?: { deadlineAtMs?: number },
  ) => Promise<CompanyClassificationResult>;
  logUsage: (input: LogProviderUsageInput) => Promise<boolean>;
  /**
   * Escribe sólo si el candidato sigue «para revisión» y nadie más escribió en
   * medio. `buildPatch` recibe la metadata RELEÍDA. false = no se escribió.
   */
  /**
   * SOURCES-CL-RESCUE-OFFICIAL-IDENTITY-1 — número fiscal oficial (SII, RES…) de lo
   * que el rescate admite sin él. Opcional: sin esto, como antes.
   */
  resolveOfficialIdentity?: RescueOfficialIdentityResolver;
  patchCandidate: (
    candidateId: string,
    buildPatch: (metadata: Record<string, unknown> | null) => CandidateRescuePatch | null,
  ) => Promise<boolean>;
  /** Igual, sobre la evidencia de una fila de Descartadas que sigue `discarded`. */
  patchDispositionEvidence: (
    dispositionId: string,
    buildEvidence: (evidence: Record<string, unknown> | null) => Record<string, unknown> | null,
  ) => Promise<boolean>;
  /** Pasa la fila de Descartadas a «Candidatos por revisar». null = no se pudo. */
  admitDisposition: (dispositionId: string, origin: SendToReviewOrigin) => Promise<string | null>;
  /**
   * Tras pasar a revisión, deja en la fila de Descartadas la decisión final del rescate
   * (antes se quedaba «en proceso»). Ausente = no se marca. Nunca bloquea.
   */
  markDispositionSent?: (dispositionId: string, rescue: Record<string, unknown>) => Promise<void>;
  /**
   * Dueña 14-11 — destino de lo rescatado que ya no cabe en la búsqueda (tope de 10):
   * la macro industria del lote y el depósito en el banco gratuito. Ausentes = esas
   * filas se revisan pero se quedan en Descartadas.
   */
  loadBatchBankTarget?: (batchId: string) => Promise<{ macroIndustryKey: string | null; industryName: string | null }>;
  depositToBank?: (item: CompanyBankDepositItem) => Promise<'deposited' | 'already_in_bank' | 'claimed' | 'failed'>;
  /** Revisión 16-11 — candado por búsqueda (migración 167). Ausente = sin candado. */
  acquireBatchLease?: (batchId: string) => Promise<'acquired' | 'busy' | 'unavailable'>;
  releaseBatchLease?: (batchId: string) => Promise<void>;
  /** Igual que `patchCandidate`, sobre una candidata ya `discarded` (marca de banco). */
  patchDiscardedCandidate?: RescueBatchDeps['patchCandidate'];
  /** «Una empresa, un vendedor»: reclama la identidad de los candidatos rescatados. */
  claimIdentities: (batchId: string, candidateIds: readonly string[]) => Promise<void>;
  /**
   * Descartes de Claude por SECTOR ya guardados en el lote (candidatos `discarded`
   * y filas de Descartadas). Ausente = no se reabren (costo cero: no llama a Claude).
   */
  loadSectorMismatchDiscards?: (batchId: string) => Promise<{
    candidates: ClassifiableCandidateRow[];
    dispositions: RescuableDispositionRow[];
  }>;
  /** Como `patchCandidate`, pero sólo si el candidato sigue `discarded`. */
  reopenDiscardedCandidate?: (
    candidateId: string,
    buildPatch: (metadata: Record<string, unknown> | null) => CandidateRescuePatch | null,
  ) => Promise<boolean>;
  /**
   * Buscador de sitio oficial para descartadas SIN dominio. Ausente = apagado
   * (`ENABLE_AGENT1_CLAUDE_DOMAIN_FINDER`): esas filas ni se cargan ni se tocan.
   */
  domainSearch?: {
    findWebsite: (input: DomainFinderInput, active: ActiveAnthropicModel) => Promise<DomainFinderOutcome>;
    /** SellUp + HubSpot, sólo lectura. Lanza si alguna de las dos no se pudo revisar. */
    checkDuplicate: (input: DuplicateCheckInput) => Promise<DomainDuplicateCheck>;
    /**
     * SOURCES-EC-CLOSE-2 — nombre comercial y sigla OFICIALES de ese número fiscal
     * (sólo lectura; `[]` si no hay o falla). Ausente = no se usan.
     */
    officialNames?: (input: { countryCode: string; taxId: string }) => Promise<string[]>;
    /**
     * AGENT1-RESCUE-KNOWN-COMPANY-GUARD-1 — ¿SellUp ya tiene esta empresa por otro
     * camino (mismo nombre base en el lote, mismo número fiscal vivo)? Sólo lectura;
     * `null` = nueva. Ausente = sólo el control por web (como antes).
     */
    findKnownCompany?: (input: {
      batchId: string;
      taxId: string | null;
      names: readonly string[];
    }) => Promise<DomainDuplicateCheck | null>;
    /**
     * 21-10 — otras filas de Descartadas de la MISMA empresa (mismo número fiscal, o
     * mismo nombre normalizado y país) con búsqueda ya hecha. Sólo lectura; ausente o
     * fallo = se busca como antes.
     */
    findPriorSearches?: (input: {
      dispositionId: string;
      taxId: string | null;
      name: string;
      countryCode: string | null;
    }) => Promise<PriorDomainSearchRow[]>;
    /**
     * ¿La misma empresa ya tuvo una búsqueda de web pagada que no sirvió hace menos de 30
     * días? Sólo lectura; `null` = no (o no se pudo leer: se busca como siempre). Ausente = no
     * se mira.
     */
    findRecentSearch?: (input: {
      dispositionId: string;
      countryCode: string | null;
      taxId: string | null;
      name: string | null;
    }) => Promise<RecentDomainSearch | null>;
  };
  /**
   * AGENT1-DELIVERY-CAP-HARD-1 — lugares libres en el lote bajo el tope de entrega
   * (máximo 10 por búsqueda): tope menos lo que ya está vivo en el lote. `null` =
   * sin tope. Ausente = sin tope (como antes).
   */
  deliverySlots?: (batchId: string) => Promise<number | null>;
  /**
   * Dueña 14-12 — revisa otra vez SellUp + HubSpot de una candidata a la que se le acaba
   * de encontrar la web (marca la duplicada sin sacarla de revisión). Ausente = no se mira.
   */
  recheckCandidateDuplicates?: (candidateId: string) => Promise<void>;
  /**
   * Dueña 14-12 — topes del lote si es una IMPORTACIÓN (crecen con su tamaño, ver
   * `import-rescue-caps.ts`); `null` = no es importación. Ausente o fallo = los de siempre.
   */
  loadBatchImportCaps?: (batchId: string) => Promise<{ costUsd: number; domainSearches: number } | null>;
  nowIso: () => string;
  nowMs: () => number;
};

export type RescueBatchSummary =
  | {
      ok: true;
      candidatesCompleted: number;
      candidatesDiscarded: number;
      candidatesUnchanged: number;
      dispositionsAdmitted: number;
      dispositionsKept: number;
      /** Otra industria UBITS: en revisión con la industria corregida, sin contar para la meta. */
      reassigned: number;
      failed: number;
      remaining: number;
      estimatedCostUsd: number;
      /**
       * AGENT1-DELIVERY-CAP-HARD-1 — descartadas que no se revisaron porque el lote ya
       * estaba en el tope de entrega (sin gasto; se quedan en Descartadas).
       */
      dispositionsCapped?: number;
      /** Dueña 14-11 — rescatadas sin lugar en la búsqueda: guardadas en el banco gratuito. */
      dispositionsBanked?: number;
      /** AUDIT-A1-WS7 — el gasto acumulado del lote llegó al tope: no se empezaron más empresas. */
      /** Dueña 14-12 — tope de gasto del lote cuando es una importación (no el de siempre). */
      batchCostCapUsd?: number;
      batchBudgetReached?: boolean;
      /** 21-10 — descartadas sin web que no se buscaron: el lote llegó al tope de búsquedas. */
      dispositionsSearchCapped?: number;
    }
  | {
      ok: false;
      /** `in_progress`: otra vuelta del rescate ya corre sobre esta búsqueda (candado 167). */
      error: 'model_not_configured' | 'quota_exhausted' | 'catalog_unavailable' | 'load_failed' | 'in_progress';
      detail?: string;
    };

type WorkItem =
  | { kind: 'candidate'; row: ClassifiableCandidateRow }
  | { kind: 'disposition'; row: RescuableDispositionRow };

type ItemOutcome =
  | {
      tag:
        | 'completed'
        | 'discarded'
        | 'unchanged'
        | 'admitted'
        | 'reassigned'
        | 'kept'
        | 'failed'
        | 'skipped'
        | 'capped'
        /** Dueña 14-11 — rescatada sin lugar en la búsqueda: se fue al banco gratuito. */
        | 'banked'
        /** 21-10 — sin web y el lote ya pagó RESCUE_BATCH_MAX_DOMAIN_SEARCHES búsquedas. */
        | 'search_capped';
      cost: number;
    };

/** AGENT1-DELIVERY-CAP-HARD-1 — lugares libres en el lote (Infinity = sin tope). */
type DeliverySlots = {
  remaining: number;
  /** Lugares apartados por filas que Claude está revisando ahora mismo. */
  reserved?: number;
  /** Filas esperando a que una revisión en curso devuelva su lugar. */
  waiters?: Array<() => void>;
};

/** Despierta a las filas que esperaban un lugar (cada una vuelve a mirar). */
function releaseSlotWaiters(slots: DeliverySlots): void {
  const waiters = slots.waiters ?? [];
  slots.waiters = [];
  for (const wake of waiters) wake();
}

/**
 * AGENT1-RESCUE-WAITS-FOR-RESERVED-SLOTS-1 — sin lugar libre pero con lugares
 * APARTADOS por revisiones en curso, la fila espera a que terminen: si esas no
 * entran, el lugar vuelve y le toca. Sólo sin lugares libres NI apartados se queda
 * en Descartadas. Prod 07-10 (Costa Rica × Servicios, bbc7a8ad): 3 lugares libres,
 * 6 revisiones a la vez; las 3 primeras terminaron sin entrar y las otras 8 (con
 * Concentrix y P&G) quedaron «capped» sin revisar.
 */
async function reserveDeliverySlot(slots: DeliverySlots): Promise<boolean> {
  while (slots.remaining <= 0) {
    if ((slots.reserved ?? 0) <= 0) return false;
    await new Promise<void>((resolve) => (slots.waiters ??= []).push(resolve));
  }
  slots.remaining--;
  slots.reserved = (slots.reserved ?? 0) + 1;
  return true;
}

/**
 * Reserva un lugar ANTES de gastar en Claude; si la fila no termina en revisión, lo
 * devuelve. Sin lugar ⇒ ni se revisa (cero gasto) y se queda en Descartadas.
 *
 * AGENT1-RESCUE-SLOTS-REQUESTED-INDUSTRY-1 — una empresa de OTRA industria
 * (`reassigned`) vuelve a revisión con su industria corregida pero NO ocupa uno
 * de los 10 lugares de la búsqueda: el lugar vuelve. Prod 07-10 (Ecuador ×
 * Retail, 2aab8384): Proexpo (mariscos) y Olimpo Flowers ocuparon lugares de
 * Retail y Kywi, Pycca o Eljuri se quedaron en Descartadas.
 */
async function rescueDispositionWithinCap(
  row: RescuableDispositionRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
  admittedIds: string[],
): Promise<ItemOutcome> {
  // Dueña 14-11 (Chile × Agroindustria f2f36ff3: 46 descartadas sin revisar porque la
  // búsqueda ya tenía sus 10): Claude revisa SIEMPRE todo lo que puede rescatar. La
  // búsqueda entrega como máximo 10; sin lugar libre la fila igual se revisa y, si es del
  // sector pedido, va al banco gratuito para búsquedas futuras (no a revisión ni a
  // Descartadas). Los topes de gasto del lote siguen igual.
  if (!(await reserveDeliverySlot(ctx.slots))) return rescueDisposition(row, ctx, deps, admittedIds, { overCap: true });
  let kept = false;
  try {
    const outcome = await rescueDisposition(row, ctx, deps, admittedIds);
    kept = keepsDeliverySlot(outcome.tag);
    return outcome;
  } finally {
    ctx.slots.reserved = (ctx.slots.reserved ?? 1) - 1;
    if (!kept) ctx.slots.remaining++;
    releaseSlotWaiters(ctx.slots);
  }
}

/** Sólo una empresa de la industria pedida que entra a revisión ocupa uno de los lugares. */
export function keepsDeliverySlot(tag: ItemOutcome['tag']): boolean {
  return tag === 'admitted';
}

/**
 * Dueña 16-11 — un candidato en revisión que resulta de OTRA industria SIGUE ocupando su
 * lugar (sigue en revisión, con la industria corregida): el tope de 10 cuenta todo lo que
 * está en revisión. Antes liberaba el lugar y la búsqueda pasaba de 10.
 */
async function rescueCandidateFreeingSlot(
  row: ClassifiableCandidateRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
): Promise<ItemOutcome> {
  return rescueCandidate(row, ctx, deps);
}

function readIcpThreshold(metadata: Record<string, unknown> | null): number {
  const gate = metadata?.icp_size_gate as { threshold?: unknown } | undefined;
  return typeof gate?.threshold === 'number' && gate.threshold > 0 ? gate.threshold : DEFAULT_ICP_MIN_EMPLOYEES;
}

function failedConditions(metadata: Record<string, unknown> | null): string[] {
  const failed = (metadata?.target_completeness as { failed_conditions?: unknown } | undefined)?.failed_conditions;
  return Array.isArray(failed) ? failed.filter((f): f is string => typeof f === 'string') : [];
}

/**
 * Lusha no escribe `target_completeness` (trae tamaño y LinkedIn confirmados) pero
 * su sector es genérico («Technology, Information & Media»): se revisa el SECTOR.
 * Decisión de la dueña 30-09.
 */
function isLushaSectorReview(row: ClassifiableCandidateRow): boolean {
  return row.source_primary === 'lusha' && !row.metadata?.target_completeness;
}

/**
 * Lote del piloto «Claude busca empresas»: sus candidatos no traen `target_completeness`
 * (lo escriben Apollo y Tavily). Sin esto, uno sin tamaño quedaba sin revisar
 * (Prod 02-10: Coelum Networks).
 */
function isUnassessedPilotCandidate(row: ClassifiableCandidateRow): boolean {
  if (row.metadata?.target_completeness) return false;
  const status = (row.metadata?.icp_size_gate as { size_status?: unknown } | undefined)?.size_status;
  return status === undefined || status === null || status === 'unknown';
}

/**
 * FEEDBACK 24-11 (FIGARANTIAS SAS, lote d546272c) — las empresas del buscador gratuito
 * de un país cuya fuente NO mide tamaño (Colombia: ranking por ventas) llegan a revisión
 * sin tamaño y sin `target_completeness`, así que el rescate no las miraba: 8 de 10 del
 * lote quedaron «tamaño sin confirmar» (40 así en Prod). Claude las revisa como al resto.
 */
export function isFreeSourceUnknownSize(
  row: ClassifiableCandidateRow,
  /** Umbral de la búsqueda (200 o lo que pidió la persona). */
  requestedMinEmployees: number = DEFAULT_ICP_MIN_EMPLOYEES,
): boolean {
  if (row.source_primary !== 'public_source') return false;
  if (row.metadata?.target_completeness) return false;
  if (typeof row.employee_count === 'number' && Number.isFinite(row.employee_count)) return false;
  // Prod 24-11 (EC, 732bc372): Ecuador mide «100+»; si se pidieron 350, eso no alcanza.
  const official = withRequestedMinEmployees(
    officialSizeSignal({
      countryCode: row.country_code,
      fromFreeLayer: true,
      sizeUnfiltered: isSizeUnfiltered(row.metadata),
    }),
    requestedMinEmployees,
  );
  if (official.measured) return false;
  const status = (row.metadata?.icp_size_gate as { size_status?: unknown } | undefined)?.size_status;
  return status === undefined || status === null || status === 'unknown';
}

/** ¿La persona pidió un tamaño mayor que el piso del ICP («más de 300 empleados»)? */
function requestedAboveIcp(requestedMinEmployees: number): boolean {
  return requestedMinEmployees > DEFAULT_ICP_MIN_EMPLOYEES;
}

/**
 * FEEDBACK 24-11 — si la persona pidió más que el umbral de la fuente oficial (p. ej.
 * 300 en Chile, donde el SII sólo garantiza 100+), lo medido ya no alcanza: Claude
 * decide el tamaño contra lo pedido. Sin pedido explícito, nada cambia.
 */
function withRequestedMinEmployees(signal: OfficialSizeSignal, requestedMinEmployees: number): OfficialSizeSignal {
  if (!requestedAboveIcp(requestedMinEmployees) || requestedMinEmployees <= signal.minEmployees) return signal;
  return { measured: false, minEmployees: requestedMinEmployees };
}

export function needsCandidateRescue(
  row: ClassifiableCandidateRow,
  nowMs: number,
  /** Lote del piloto «Claude busca empresas» (`metadata.claude_company_search`). */
  options: {
    includeUnassessed?: boolean;
    requestedMinEmployees?: number;
    /** Dueña 14-12 — hay buscador de web: una candidata sin web también se completa. */
    canSearchWebsite?: boolean;
  } = {},
): boolean {
  if (row.status !== 'needs_review') return false;
  if (candidateLacksWebsite(row) && !(options.canSearchWebsite && candidateWebsiteSearchPending(row.metadata))) {
    return false;
  }
  if (
    !rescueStillPending(
      row.metadata?.[CLAUDE_RESCUE_METADATA_KEY],
      nowMs,
      row.metadata?.claude_classification,
      retryAttemptsOf(row.metadata),
    )
  ) {
    return false;
  }
  if (isLushaSectorReview(row)) return true;
  if (options.includeUnassessed && isUnassessedPilotCandidate(row)) return true;
  if (isFreeSourceUnknownSize(row, options.requestedMinEmployees)) return true;
  if (isUncompletedImport(row)) return true;
  return failedConditions(row.metadata).some((f) => (CLASSIFIABLE_FAILED_CONDITIONS as readonly string[]).includes(f));
}

function sizeAlreadyConfirmed(metadata: Record<string, unknown> | null): boolean {
  const status = (metadata?.icp_size_gate as { size_status?: unknown } | undefined)?.size_status;
  return typeof status === 'string' && status.startsWith('confirmed');
}

type RescueRunContext = {
  batchId: string;
  /** FEEDBACK 24-11 — umbral de tamaño de la búsqueda (200 o lo que pidió la persona). */
  requestedMinEmployees: number;
  triggeredBy: string | null;
  catalog: readonly ClassifierCatalogIndustry[];
  active: ActiveAnthropicModel;
  /** Macroindustria pedida: autoridad para «coincide con el lote» (no el `industry` del proveedor). */
  requestedIndustry: { id: string; name: string } | null;
  /**
   * Se enciende al primer error de la CUENTA de Anthropic (saldo, credenciales):
   * no se empieza ninguna empresa más en esta corrida.
   */
  halt: { accountError: boolean };
  /**
   * AUDIT-A1-WS7 — tope DURO por empresa (ms epoch): el plazo para EMPEZAR empresas
   * más un margen. Antes una empresa empezada al final del plazo podía seguir varios
   * minutos (continuaciones, turno forzado, descargas).
   */
  companyDeadlineAtMs?: number;
  /** AGENT1-DELIVERY-CAP-HARD-1 — lugares libres bajo el tope de entrega. */
  slots: DeliverySlots;
  /** ¿La búsqueda tiene tope de entrega? (`false` en Árbol, Competidores y Proveedores, o sin variable). */
  deliveryCapped: boolean;
  /**
   * AGENT1-CORPORATE-TREE-8 — webs del grupo de un lote del árbol. Si el buscador encuentra una
   * de ellas para una filial con número fiscal, no es «duplicada»: usa la web de la matriz
   * (Prod 15-10, Bimbo: Bimbo Ecuador, RUC y 1.154 trabajadores, quedó duplicada por grupobimbo.com).
   */
  groupDomains?: ReadonlySet<string>;
  /** Prod 24-11 — el lote es de la búsqueda en árbol (aunque no tenga webs del grupo). */
  corporateTree?: boolean;
  /**
   * AGENT1-CLAIMS-IDENTITY-DOMAIN-CROSSCHECK-1 — candidatos VIVOS a los que el
   * rescate les agregó su número fiscal oficial: se reclaman al final junto con
   * lo admitido, para que el NIT también quede ocupado en todo SellUp.
   */
  fiscalIdentityCandidateIds?: string[];
  /** 21-10 — búsquedas del sitio pagadas: antes de esta corrida y en ella. */
  domainSearches?: { before: number; thisRun: number };
  /** Tope de búsquedas del sitio del lote; por defecto RESCUE_BATCH_MAX_DOMAIN_SEARCHES. */
  maxDomainSearches?: number;
};

/** ¿Es el rescate de un lote del árbol? (tiene las webs del grupo guardadas). */
function isCorporateTreeRun(ctx: RescueRunContext): boolean {
  return ctx.corporateTree === true || (ctx.groupDomains?.size ?? 0) > 0;
}

/** ¿Ya se pagaron todas las búsquedas del sitio permitidas para el lote? */
function domainSearchCapReached(ctx: RescueRunContext): boolean {
  const used = ctx.domainSearches ? ctx.domainSearches.before + ctx.domainSearches.thisRun : 0;
  return used >= (ctx.maxDomainSearches ?? RESCUE_BATCH_MAX_DOMAIN_SEARCHES);
}

/** Aparta una búsqueda (síncrono: ningún hilo puede pasarse del tope). */
function reserveDomainSearch(ctx: RescueRunContext): boolean {
  if (domainSearchCapReached(ctx)) return false;
  ctx.domainSearches = { before: ctx.domainSearches?.before ?? 0, thisRun: (ctx.domainSearches?.thisRun ?? 0) + 1 };
  return true;
}

function candidateToCompany(row: ClassifiableCandidateRow, ctx: RescueRunContext): ClassifierCompanyInput {
  return {
    candidateId: row.id,
    name: row.name ?? '',
    websiteOrDomain: row.website ?? row.domain,
    countryCode: row.country_code,
    countryName: row.country,
    currentIndustryId: ctx.requestedIndustry?.id ?? row.industry_id,
    currentIndustryName: ctx.requestedIndustry ? null : row.industry ?? null,
    requestedIndustryName: ctx.requestedIndustry?.name ?? row.industry ?? null,
  };
}

async function safeClassify(
  company: ClassifierCompanyInput,
  catalog: readonly ClassifierCatalogIndustry[],
  active: ActiveAnthropicModel,
  deps: RescueBatchDeps,
  deadlineAtMs?: number,
): Promise<CompanyClassificationResult | null> {
  try {
    return await deps.classify(company, catalog, active, deadlineAtMs !== undefined ? { deadlineAtMs } : undefined);
  } catch (err) {
    console.error('[claude-rescue] classify failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

async function logUsage(result: CompanyClassificationResult, batchId: string, triggeredBy: string | null, deps: RescueBatchDeps) {
  const log = buildClassifierUsageLog(result, { batchId, triggeredBy, classifiedAt: deps.nowIso() });
  if (log) await deps.logUsage({ ...log, metadata: { ...(log.metadata ?? {}), flow: 'claude_rescue' } });
}

async function rescueCandidate(
  row: ClassifiableCandidateRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
): Promise<ItemOutcome> {
  if (ctx.halt.accountError) return { tag: 'skipped', cost: 0 };
  const claimed = await deps.patchCandidate(row.id, (metadata) =>
    rescueStillPending(metadata?.[CLAUDE_RESCUE_METADATA_KEY], deps.nowMs(), metadata?.claude_classification, retryAttemptsOf(metadata))
      ? { metadata: { ...(metadata ?? {}), [CLAUDE_RESCUE_METADATA_KEY]: buildRescueInProgress(deps.nowIso()) } }
      : null,
  );
  if (!claimed) return { tag: 'skipped', cost: 0 };
  if (candidateLacksWebsite(row)) {
    const step = await findCandidateWebsite(row, ctx, deps);
    if (step.kind === 'stop') return step.outcome;
    return classifyAndDecideCandidate(step.row, ctx, deps, step.cost);
  }
  return classifyAndDecideCandidate(row, ctx, deps, 0);
}

/**
 * Dueña 14-12 — candidata en revisión SIN web (importaciones): Claude busca su web
 * primero. Encontrada y comprobada ⇒ se guarda en la fila, se revisan otra vez los
 * duplicados con la web nueva y sigue el completado. No encontrada ⇒ queda anotado y la
 * candidata sigue en revisión como estaba (no se vuelve a pagar).
 */
async function findCandidateWebsite(
  row: ClassifiableCandidateRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
): Promise<{ kind: 'found'; row: ClassifiableCandidateRow; cost: number } | { kind: 'stop'; outcome: ItemOutcome }> {
  const release = (extra: Record<string, unknown> = {}) =>
    deps.patchCandidate(row.id, (metadata) => ({ metadata: { ...restoreRescueMarker(metadata, row.metadata), ...extra } }));
  const domainSearch = deps.domainSearch;
  if (!domainSearch || !reserveDomainSearch(ctx)) {
    await release();
    return { kind: 'stop', outcome: { tag: 'search_capped', cost: 0 } };
  }
  const searchRow = candidateAsDomainSearchRow(row);
  const startedMs = deps.nowMs();
  let outcome: DomainFinderOutcome;
  try {
    outcome = await domainSearch.findWebsite(buildDomainFinderInput(searchRow, row.country ?? null), ctx.active);
  } catch (err) {
    console.error('[claude-rescue] candidate domain search failed:', err instanceof Error ? err.message : err);
    outcome = { found: false, reason: 'model_error', errorCode: 'unexpected_error', usage: null };
  }
  const searchedAt = deps.nowIso();
  const log = buildDomainSearchUsageLog(outcome, {
    batchId: ctx.batchId,
    dispositionId: row.id,
    triggeredBy: ctx.triggeredBy,
    searchedAt,
    durationMs: deps.nowMs() - startedMs,
  });
  if (log) await deps.logUsage({ ...log, metadata: { ...(log.metadata ?? {}), candidate_id: row.id, for_review_candidate: true } });
  const cost = outcome.usage?.estimatedCostUsd ?? 0;
  if (isAccountLevelModelError(outcome)) ctx.halt.accountError = true;

  const notFound: Extract<DomainFinderOutcome, { found: false }> | null = !outcome.found
    ? outcome
    : institutionWebMatchesName(outcome.domain, [row.name ?? ''])
      ? null
      : { found: false, reason: 'identity_not_confirmed', claimedUrl: outcome.website, usage: null };
  // Dueña 14-12 — la web propuesta que no se pudo comprobar, como pista si lleva el nombre.
  const hint = notFound ? candidateClaimedWebsiteHint(searchRow, notFound) : null;
  if (!hint && (notFound || !outcome.found)) {
    const miss = notFound ?? { found: false as const, reason: 'identity_not_confirmed' as const, usage: null };
    const saved = await deps.patchCandidate(row.id, (metadata) => ({
      metadata: buildCandidateWebsiteNotFoundMetadata({ metadata, previous: row.metadata, outcome: miss, decidedAt: searchedAt }),
    }));
    return { kind: 'stop', outcome: { tag: saved ? 'unchanged' : 'failed', cost } };
  }

  const found =
    hint ?? (outcome.found ? { website: outcome.website, domain: outcome.domain, verification: outcome.verification } : null);
  if (!found) return { kind: 'stop', outcome: { tag: 'failed', cost } };
  const saved = await deps.patchCandidate(row.id, (metadata) => ({
    website: found.website,
    domain: found.domain,
    metadata: buildFoundEvidence(metadata, found, searchedAt),
  }));
  if (!saved) return { kind: 'stop', outcome: { tag: 'failed', cost } };
  if (deps.recheckCandidateDuplicates) {
    await deps.recheckCandidateDuplicates(row.id).catch((err: unknown) =>
      console.error('[claude-rescue] candidate duplicate recheck failed:', err instanceof Error ? err.message : err),
    );
  }
  return { kind: 'found', row: { ...row, website: found.website, domain: found.domain }, cost };
}

async function classifyAndDecideCandidate(
  row: ClassifiableCandidateRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
  websiteCost: number,
): Promise<ItemOutcome> {
  const result = await safeClassify(candidateToCompany(row, ctx), ctx.catalog, ctx.active, deps, ctx.companyDeadlineAtMs);
  if (!result) return { tag: 'failed', cost: websiteCost };
  await logUsage(result, ctx.batchId, ctx.triggeredBy, deps);

  // SOURCES-FREE-LAYER-OFFICIAL-SIZE-1 — tamaño ya medido por la fuente oficial.
  const official = withRequestedMinEmployees(
    officialSizeSignal({
      countryCode: row.country_code,
      fromFreeLayer: row.source_primary === 'public_source',
      sizeUnfiltered: isSizeUnfiltered(row.metadata),
    }),
    ctx.requestedMinEmployees,
  );
  const minEmployees = official.measured
    ? official.minEmployees
    : Math.max(readIcpThreshold(row.metadata), requestedAboveIcp(ctx.requestedMinEmployees) ? ctx.requestedMinEmployees : 0);
  const decided = decideRescue(result, {
    icpMinEmployees: minEmployees,
    requestedIndustryName: ctx.requestedIndustry?.name ?? row.industry ?? null,
    sizeAlreadyConfirmed: official.measured || sizeAlreadyConfirmed(row.metadata),
    sizePassedIcpGate: icpGatePassed(row.metadata),
  });
  // Dueña 17-11 — con tope, la de otra industria sale de revisión y va al banco de SU
  // industria (Prod 16/17-11: Bancoppel en Manufactura, WOM en Retail). Sin tope (Árbol,
  // Competidores, Proveedores) sigue en revisión con la industria corregida.
  // Sin banco conectado no se saca de revisión (se perdería en Descartadas).
  const canBank = !!deps.depositToBank && !!deps.patchDiscardedCandidate;
  const bankElsewhere = decided.kind === 'reassign' && ctx.deliveryCapped && canBank ? decided : null;
  const decision = bankElsewhere ? reassignAsSectorDiscard(bankElsewhere) : decided;
  const decidedAt = deps.nowIso();
  const identity =
    decision.kind === 'admit'
      ? await lookUpRescueOfficialIdentity(deps.resolveOfficialIdentity, {
          name: row.name ?? '',
          website: row.website,
          domain: row.domain,
          countryCode: row.country_code,
          country: row.country,
          existingTaxIdentifier: row.tax_identifier ?? null,
        })
      : null;
  const saved = await deps.patchCandidate(row.id, (metadata) =>
    withRescueOfficialIdentity(
      decision.kind === 'discard'
        ? buildCandidateRescuePatch({ metadata, result, decision, minEmployees, decidedAt })
        : withClaudeSizeLabel(buildCandidateRescuePatch({ metadata, result, decision, minEmployees, decidedAt }), row, result.employeeRange),
      identity,
    ),
  );
  const cost = websiteCost + (result.usage?.estimatedCostUsd ?? 0);
  if (!saved) return { tag: 'failed', cost };
  if (decision.kind === 'admit' && identity) ctx.fiscalIdentityCandidateIds?.push(row.id);
  if (decision.kind === 'discard') {
    // Dueña 14-11 — de otra industria y viable: además de salir de revisión, al banco.
    const elsewhere = bankElsewhere ?? viableInOtherIndustry(result, decision, {
      icpMinEmployees: minEmployees,
      requestedIndustryName: ctx.requestedIndustry?.name ?? row.industry ?? null,
      sizeAlreadyConfirmed: official.measured || sizeAlreadyConfirmed(row.metadata),
      sizePassedIcpGate: icpGatePassed(row.metadata),
    });
    if (elsewhere && (await bankDiscardedCandidate(row, ctx, deps, { result, decision: elsewhere, decidedAt }))) {
      return { tag: 'banked', cost };
    }
    return { tag: 'discarded', cost };
  }
  if (decision.kind === 'reassign') return { tag: 'reassigned', cost };
  if (decision.kind === 'admit') return { tag: 'completed', cost };
  return { tag: 'unchanged', cost };
}

type WebsiteStep =
  | { kind: 'found'; found: FoundWebsite; cost: number }
  | { kind: 'done'; outcome: ItemOutcome }
  /** AGENT1-RESCUE-SUBSIDIARY-WITHOUT-WEB-1 — filial grande cuya única web es la de la matriz. */
  | {
      kind: 'parent';
      parent: ParentGroupWebsite;
      outcome: Extract<DomainFinderOutcome, { found: false }>;
      searchedAt: string;
      cost: number;
    }
  /** 21-10 — había que pagar la búsqueda y el lote ya llegó al tope. */
  | { kind: 'search_capped' };

/**
 * AGENT1-RESCUE-SUBSIDIARY-WITHOUT-WEB-1 — ¿la fuente OFICIAL dice que es grande?
 * Sólo filas del buscador gratuito: la fuente ya filtra por tamaño (CL, EC, DO, PE),
 * trae los trabajadores (≥ umbral) o la marca «grande» por tramo (CR: Grandes
 * Contribuyentes de Hacienda, dueña 07-10). Sin ese dato, no entra sin web.
 */
/** Trabajadores que la fuente oficial informa para la descartada, o `null`. */
function officialWorkers(row: Pick<RescuableDispositionRow, 'evidence'>): number | null {
  const workers = (row.evidence?.official_workforce as { workers?: unknown } | undefined)?.workers;
  return typeof workers === 'number' && Number.isFinite(workers) ? workers : null;
}

/**
 * AGENT1-RESCUE-SIZE-UNFILTERED-1 — las más grandes según la fuente oficial primero (la
 * ventana del rescate es corta: Prod 15-10, Entel y Soaint quedaron sin revisar); las sin
 * dato después, en el orden de siempre.
 */
export function byOfficialWorkforceDesc(
  a: Pick<RescuableDispositionRow, 'evidence'>,
  b: Pick<RescuableDispositionRow, 'evidence'>,
): number {
  return (officialWorkers(b) ?? -1) - (officialWorkers(a) ?? -1);
}

export function isOfficiallyLargeFreeLayerRow(
  row: Pick<RescuableDispositionRow, 'round_origin' | 'country_code' | 'evidence'>,
): boolean {
  if (row.round_origin !== 'free_source' || row.evidence?.tax_identifier_present !== true) return false;
  const official = officialSizeSignal({ countryCode: row.country_code, fromFreeLayer: true, sizeUnfiltered: isSizeUnfiltered(row.evidence) });
  if (official.measured) return true;
  const workforce = row.evidence?.official_workforce as { workers?: unknown } | undefined;
  if (typeof workforce?.workers === 'number' && workforce.workers >= official.minEmployees) return true;
  const band = row.evidence?.official_size_band as { band?: unknown } | undefined;
  return band?.band === 'large';
}

/**
 * AGENT1-RESCUE-KNOWN-TAX-BEFORE-SEARCH-1 — con número fiscal, ¿otra candidata viva ya lo
 * tiene? Entonces es la misma empresa: no se paga la búsqueda de su web. Sólo el número
 * fiscal (el nombre se compara después, con la web en la mano). Fail-open: si la lectura
 * falla, se busca como antes.
 */
async function knownByTaxIdBeforeSearch(
  row: RescuableDispositionRow,
  ctx: RescueRunContext,
  taxId: string | null,
  domainSearch: NonNullable<RescueBatchDeps['domainSearch']>,
): Promise<DomainDuplicateCheck | null> {
  if (taxId === null || !domainSearch.findKnownCompany) return null;
  try {
    return await domainSearch.findKnownCompany({ batchId: ctx.batchId, taxId, names: [] });
  } catch (err) {
    console.error('[claude-rescue] known tax id check failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** Fail-open: si no se puede leer, se busca como siempre (sólo se pierde el ahorro). */
async function recentSearchBeforePaying(
  row: RescuableDispositionRow,
  taxId: string | null,
  domainSearch: NonNullable<RescueBatchDeps['domainSearch']>,
): Promise<RecentDomainSearch | null> {
  if (!domainSearch.findRecentSearch) return null;
  try {
    return await domainSearch.findRecentSearch({
      dispositionId: row.id,
      countryCode: row.country_code,
      taxId,
      name: dispositionDisplayName(row),
    });
  } catch (err) {
    console.error('[claude-rescue] recent search check failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * 21-10 — búsqueda ya hecha para la MISMA empresa en otra fila de Descartadas.
 * Fail-open: si la lectura falla, se busca como antes.
 */
async function priorDomainSearch(
  row: RescuableDispositionRow,
  taxId: string | null,
  officialNamesNeeded: boolean,
  deps: RescueBatchDeps,
  domainSearch: NonNullable<RescueBatchDeps['domainSearch']>,
): Promise<ReturnType<typeof reusablePriorDomainSearch>> {
  if (!domainSearch.findPriorSearches) return null;
  try {
    const rows = await domainSearch.findPriorSearches({
      dispositionId: row.id,
      taxId,
      name: row.name,
      countryCode: row.country_code,
    });
    return reusablePriorDomainSearch(rows, deps.nowMs(), { officialNamesNeeded });
  } catch (err) {
    console.error('[claude-rescue] prior domain search read failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

/**
 * Descartada SIN dominio: Claude busca el sitio oficial y se revisan duplicados.
 * Sólo sigue al rescate si el sitio quedó comprobado y la empresa es NUEVA.
 */
async function resolveDispositionWebsite(
  row: RescuableDispositionRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
  domainSearch: NonNullable<RescueBatchDeps['domainSearch']>,
): Promise<WebsiteStep> {
  let found = readFoundWebsite(row.evidence);
  let cost = 0;
  // SOURCES-EC-CLOSE-2 — nombre comercial / sigla oficial del mismo número fiscal.
  const country = (row.country_code ?? '').toUpperCase();
  const taxId = dispositionTaxId(row);
  const usesOfficialNames = !found && !!domainSearch.officialNames && OFFICIAL_NAME_COUNTRIES.has(country) && taxId !== null;
  let officialNames: string[] = [];
  if (usesOfficialNames && taxId !== null) {
    try {
      officialNames = await domainSearch.officialNames!({ countryCode: country, taxId });
    } catch {
      officialNames = [];
    }
  }
  // La web que Claude ya había propuesto antes: si es la marca oficial, vale sin volver a pagar.
  const officialFallback = (claimedUrl: string | null | undefined): FoundWebsite | null =>
    officialTradeNameWebsite(claimedUrl, officialNames, dispositionDisplayName(row), country) ??
    (usesOfficialNames ? registryFirstWordWebsite(claimedUrl, dispositionDisplayName(row), country) : null);
  if (!found) found = officialFallback(previousClaimedUrl(row.evidence));
  if (!found) {
    const known = await knownByTaxIdBeforeSearch(row, ctx, taxId, domainSearch);
    if (known) {
      const saved = await deps.patchDispositionEvidence(row.id, (evidence) =>
        buildDomainSearchStaysEvidence(evidence, { kind: 'known_before_search', duplicate: known }, deps.nowIso()),
      );
      return { kind: 'done', outcome: { tag: saved ? 'kept' : 'failed', cost: 0 } };
    }
    const recent = await recentSearchBeforePaying(row, taxId, domainSearch);
    if (recent) {
      const saved = await deps.patchDispositionEvidence(row.id, (evidence) =>
        buildDomainSearchStaysEvidence(evidence, { kind: 'recent_search', previous: recent }, deps.nowIso()),
      );
      return { kind: 'done', outcome: { tag: saved ? 'kept' : 'failed', cost: 0 } };
    }
  }
  if (!found) {
    // 21-10 — la misma empresa ya buscada en otra fila (otro lote): no se vuelve a pagar.
    const prior = await priorDomainSearch(row, taxId, usesOfficialNames, deps, domainSearch);
    let outcome: DomainFinderOutcome;
    let searchedAt: string;
    if (prior) {
      outcome = prior.outcome;
      searchedAt = deps.nowIso();
    } else {
      if (!reserveDomainSearch(ctx)) return { kind: 'search_capped' };
      const startedMs = deps.nowMs();
      try {
        outcome = await domainSearch.findWebsite(buildDomainFinderInput(row, null, officialNames), ctx.active);
      } catch (err) {
        console.error('[claude-rescue] domain search failed:', err instanceof Error ? err.message : err);
        outcome = { found: false, reason: 'model_error', errorCode: 'unexpected_error', usage: null };
      }
      searchedAt = deps.nowIso();
      const log = buildDomainSearchUsageLog(outcome, {
        batchId: ctx.batchId,
        dispositionId: row.id,
        triggeredBy: ctx.triggeredBy,
        searchedAt,
        durationMs: deps.nowMs() - startedMs,
      });
      if (log) await deps.logUsage(log);
      cost = outcome.usage?.estimatedCostUsd ?? 0;
      if (isAccountLevelModelError(outcome)) ctx.halt.accountError = true;
    }
    // d6: la web propuesta no abrió, pero la empresa trae número fiscal oficial y el
    // dominio lleva su nombre ⇒ sigue como PISTA sin confirmar.
    const official = outcome.found ? null : officialFallback(outcome.claimedUrl);
    const hint = official ?? unverifiedWebsiteHint(row, outcome);
    // AGENT1-RESCUE-SUBSIDIARY-WITHOUT-WEB-1 — filial grande con sólo la web de la matriz.
    const parent = !hint && !outcome.found && isOfficiallyLargeFreeLayerRow(row) ? parentGroupWebsite(row, outcome) : null;
    if (parent && !outcome.found) return { kind: 'parent', parent, outcome, searchedAt, cost };
    if (hint) {
      found = hint;
    } else if (!outcome.found) {
      const saved = await deps.patchDispositionEvidence(row.id, (evidence) =>
        buildDomainSearchStaysEvidence(evidence, { kind: 'not_found', outcome }, searchedAt, {
          officialNamesChecked: usesOfficialNames,
          ...(prior ? { reusedFrom: prior.fromId } : {}),
        }),
      );
      return { kind: 'done', outcome: { tag: saved ? 'kept' : 'failed', cost } };
    } else {
      found = { website: outcome.website, domain: outcome.domain, verification: outcome.verification };
    }
  }

  // AGENT1-RESCUE-INSTITUTION-WEB-NAME-1 — una web .gob/.edu de OTRA entidad no vale.
  if (!institutionWebMatchesName(found.domain, [dispositionDisplayName(row), row.name ?? '', ...officialNames])) {
    const at = deps.nowIso();
    const outcome = { found: false as const, reason: 'identity_not_confirmed' as const, claimedUrl: found.website, usage: null };
    const saved = await deps.patchDispositionEvidence(row.id, (evidence) =>
      buildDomainSearchStaysEvidence(evidence, { kind: 'not_found', outcome }, at, { officialNamesChecked: usesOfficialNames }),
    );
    return { kind: 'done', outcome: { tag: saved ? 'kept' : 'failed', cost } };
  }

  let duplicate: DomainDuplicateCheck;
  try {
    duplicate = await domainSearch.checkDuplicate({
      name: dispositionDisplayName(row),
      website: found.website,
      domain: found.domain,
      countryCode: row.country_code,
    });
  } catch (err) {
    // Sin poder revisar SellUp/HubSpot NO se admite: se guarda el sitio y se reintenta.
    console.error('[claude-rescue] duplicate check failed:', err instanceof Error ? err.message : err);
    const at = deps.nowIso();
    const kept = found;
    await deps.patchDispositionEvidence(row.id, (evidence) =>
      withRetryAttempt({
        ...buildFoundEvidence(evidence, kept, at),
        [CLAUDE_RESCUE_METADATA_KEY]: { ...buildRescueInProgress(at), decision: 'retryable' },
      }),
    );
    return { kind: 'done', outcome: { tag: 'failed', cost } };
  }
  if (duplicate.status === 'new_candidate' && domainSearch.findKnownCompany) {
    // La web encontrada puede ser OTRA de una empresa que SellUp ya tiene (Prod 07-10:
    // «PYCCA S.A.» con polipapel.com mientras «Pycca», pycca.com, ya estaba en el lote).
    // Fail-open: el control por web ya pasó; un fallo de esta lectura sólo se registra.
    try {
      const known = await domainSearch.findKnownCompany({
        batchId: ctx.batchId,
        taxId,
        names: [dispositionDisplayName(row), row.name ?? ''],
      });
      if (known) duplicate = known;
    } catch (err) {
      console.error('[claude-rescue] known company check failed:', err instanceof Error ? err.message : err);
    }
  }
  // AGENT1-CORPORATE-TREE-8 — en el árbol, la web del GRUPO no hace duplicada a una filial con
  // número fiscal: sigue por la vía de la filial sin web propia (la web queda de referencia).
  if (
    duplicate.status !== 'new_candidate' &&
    ctx.groupDomains?.has(found.domain.toLowerCase()) &&
    row.evidence?.tax_identifier_present === true
  ) {
    const parentOutcome = { found: false as const, reason: 'identity_not_confirmed' as const, claimedUrl: found.website, usage: null };
    return {
      kind: 'parent',
      parent: { website: found.website, domain: found.domain },
      outcome: parentOutcome,
      searchedAt: deps.nowIso(),
      cost,
    };
  }
  if (duplicate.status !== 'new_candidate') {
    const at = deps.nowIso();
    const kept = found;
    const saved = await deps.patchDispositionEvidence(row.id, (evidence) =>
      buildDomainSearchStaysEvidence(evidence, { kind: 'duplicate', found: kept, duplicate }, at),
    );
    return { kind: 'done', outcome: { tag: saved ? 'kept' : 'failed', cost } };
  }
  return { kind: 'found', found, cost };
}

/**
 * AGENT1-RESCUE-SUBSIDIARY-WITHOUT-WEB-1 — filial GRANDE (según la fuente oficial) de un
 * grupo cuya única web es la de la matriz (amazon.com para AMAZON SUPPORT SERVICES COSTA
 * RICA). Entra a revisión SIN web sólo si, además:
 *   · no es duplicada (SellUp + HubSpot por NOMBRE, y la guarda de nombre/número fiscal;
 *     nunca por el dominio global, que sería la matriz);
 *   · Claude, leyendo la web de la matriz, CONFIRMA la industria pedida.
 * La web global nunca se guarda como la del candidato (sólo como referencia), el reclamo
 * «una empresa, un vendedor» va por el número fiscal, y el tamaño es el oficial (no el
 * de la matriz). Si algo falla, se queda en Descartadas como antes.
 */
/** Columnas que en la vía de la matriz describirían a la MATRIZ, no a la filial. */
const PARENT_PAGE_COLUMNS = [
  'website',
  'employee_count',
  'employee_count_status',
  'employee_count_source',
  'employee_count_confidence',
  'company_size',
] as const;

function withoutKeys(record: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));
}

async function rescueParentGroupDisposition(
  row: RescuableDispositionRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
  domainSearch: NonNullable<RescueBatchDeps['domainSearch']>,
  admittedIds: string[],
  step: Extract<WebsiteStep, { kind: 'parent' }>,
  options: { overCap?: boolean } = {},
): Promise<ItemOutcome> {
  const { parent, outcome, searchedAt } = step;
  const displayName = dispositionDisplayName(row);
  const parentRef = (extra: Record<string, unknown>) => ({
    [PARENT_GROUP_WEBSITE_KEY]: { website: parent.website, domain: parent.domain, searched_at: searchedAt, ...extra },
  });
  const stays = async (extra: Record<string, unknown>, cost: number): Promise<ItemOutcome> => {
    const saved = await deps.patchDispositionEvidence(row.id, (evidence) => ({
      ...buildDomainSearchStaysEvidence(evidence, { kind: 'not_found', outcome }, searchedAt),
      ...parentRef(extra),
    }));
    return { tag: saved ? 'kept' : 'failed', cost };
  };

  let duplicate: DomainDuplicateCheck;
  try {
    duplicate = await domainSearch.checkDuplicate({ name: displayName, website: null, domain: null, countryCode: row.country_code });
    if (duplicate.status === 'new_candidate' && domainSearch.findKnownCompany) {
      const known = await domainSearch
        .findKnownCompany({ batchId: ctx.batchId, taxId: dispositionTaxId(row), names: [displayName, row.name ?? ''] })
        .catch(() => null);
      if (known) duplicate = known;
    }
  } catch (err) {
    console.error('[claude-rescue] parent-group duplicate check failed:', err instanceof Error ? err.message : err);
    return stays({ decision: 'retryable' }, step.cost);
  }
  if (duplicate.status !== 'new_candidate') return stays({ duplicate_status: duplicate.status }, step.cost);

  // En el árbol no hay industria pedida: vale el parentesco con el grupo, no el sector.
  const isTree = isCorporateTreeRun(ctx);
  const company = { ...dispositionToCompanyInput(row), name: displayName, websiteOrDomain: parent.website };
  const result = await safeClassify(
    ctx.requestedIndustry
      ? { ...company, currentIndustryId: ctx.requestedIndustry.id, currentIndustryName: null, requestedIndustryName: ctx.requestedIndustry.name }
      : { ...company, requestedIndustryName: isTree ? null : row.industry },
    ctx.catalog,
    ctx.active,
    deps,
    ctx.companyDeadlineAtMs,
  );
  if (!result) return stays({ decision: 'classification_failed' }, step.cost);
  await logUsage(result, ctx.batchId, ctx.triggeredBy, deps);
  const cost = step.cost + (result.usage?.estimatedCostUsd ?? 0);

  const official = officialSizeSignal({ countryCode: row.country_code, fromFreeLayer: true, sizeUnfiltered: isSizeUnfiltered(row.evidence) });
  const decision = decideRescue(result, {
    icpMinEmployees: official.minEmployees,
    requestedIndustryName: ctx.requestedIndustry?.name ?? (isTree ? null : row.industry),
    sizeAlreadyConfirmed: true,
    officialSizeMeasured: true,
  });
  if (decision.kind !== 'admit' || (!decision.sectorConfirmed && !isTree)) {
    return stays({ sector_confirmed: false, decision: decision.kind }, cost);
  }

  // Revisión 16-11 — sin lugar en la búsqueda (o lleno ahora) no entra a revisión; sin web
  // propia tampoco puede ir al banco: se queda con la web de la matriz anotada.
  if (options.overCap || (await batchIsFullNow(ctx, deps))) {
    return stays({ sector_confirmed: true, decision: 'admit_over_delivery_cap' }, cost);
  }
  const decidedAt = deps.nowIso();
  const base = buildDispositionAdmissionOrigin(result, decision, official.minEmployees, decidedAt);
  // Lo que Claude leyó en la web de la MATRIZ (sitio, empleados) no es de la filial.
  const columns = withoutKeys(base.columns ?? {}, PARENT_PAGE_COLUMNS);
  const metadata = withoutKeys(base.metadata, ['icp_size_gate']);
  const candidateId = await deps.admitDisposition(row.id, {
    ...base,
    reviewNote: `Filial de grupo sin web propia (la web ${parent.domain} es de la matriz). Rescatada por Claude: ${
      result.sector?.industryName ?? 'sector del lote'
    }. Completar la web local.`,
    metadata: { ...metadata, ...parentRef({ web_pending: true }) },
    // La web del proveedor puede ser la rechazada (no es de la empresa): nunca se hereda.
    columns: { ...columns, name: displayName, domain: null, website: null },
  });
  if (!candidateId) return { tag: 'failed', cost };
  admittedIds.push(candidateId);
  await markSent(deps, row.id, base.metadata);
  return { tag: 'admitted', cost };
}

async function rescueDisposition(
  row: RescuableDispositionRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
  admittedIds: string[],
  /** Sin lugar libre en la búsqueda: lo que es del sector pedido va al banco. */
  options: { overCap?: boolean } = {},
): Promise<ItemOutcome> {
  // Cuenta de Anthropic caída: ni se marca «en proceso» (quedaría colgada 15 min).
  if (ctx.halt.accountError) return { tag: 'skipped', cost: 0 };
  // 21-10 — tope de búsquedas del lote ya alcanzado: sin web guardada ni marcar «en proceso».
  if (!row.domain && domainSearchCapReached(ctx) && !readFoundWebsite(row.evidence)) {
    return { tag: 'search_capped', cost: 0 };
  }
  const claimed = await deps.patchDispositionEvidence(row.id, (evidence) =>
    needsDispositionRescue({ ...row, evidence }, deps.nowMs(), !!deps.domainSearch)
      ? buildDispositionInProgressEvidence(evidence, deps.nowIso())
      : null,
  );
  if (!claimed) return { tag: 'skipped', cost: 0 };

  let found: FoundWebsite | null = null;
  let searchCost = 0;
  if (!row.domain) {
    if (!deps.domainSearch) return { tag: 'skipped', cost: 0 };
    const step = await resolveDispositionWebsite(row, ctx, deps, deps.domainSearch);
    if (step.kind === 'search_capped') {
      // Otro hilo se llevó la última búsqueda: la fila vuelve a como estaba (no «en proceso»).
      const original = row.evidence?.[CLAUDE_RESCUE_METADATA_KEY];
      await deps.patchDispositionEvidence(row.id, (evidence) => {
        const rest = withoutKeys(evidence ?? {}, [CLAUDE_RESCUE_METADATA_KEY]);
        return original === undefined ? rest : { ...rest, [CLAUDE_RESCUE_METADATA_KEY]: original };
      });
      return { tag: 'search_capped', cost: 0 };
    }
    if (step.kind === 'done') return step.outcome;
    if (step.kind === 'parent') {
      return rescueParentGroupDisposition(row, ctx, deps, deps.domainSearch, admittedIds, step, options);
    }
    found = step.found;
    searchCost = step.cost;
  }

  const baseCompany = dispositionToCompanyInput(row);
  const company = found
    ? { ...baseCompany, name: dispositionDisplayName(row), websiteOrDomain: found.website }
    : baseCompany;
  const result = await safeClassify(
    ctx.requestedIndustry
      ? {
          ...company,
          currentIndustryId: ctx.requestedIndustry.id,
          currentIndustryName: null,
          requestedIndustryName: ctx.requestedIndustry.name,
        }
      : { ...company, requestedIndustryName: row.industry },
    ctx.catalog,
    ctx.active,
    deps,
    ctx.companyDeadlineAtMs,
  );
  // Sitio ya pagado y comprobado: se guarda aunque la clasificación falle.
  // Dueña 16-11 — al banco va con la web que la IA ACABA de encontrar (antes iba sin web y
  // el banco la rechazaba: «BO Chile Packaging», bank_outcome failed).
  const bankRow: RescuableDispositionRow = found ? { ...row, domain: found.domain } : row;
  const withFound = (evidence: Record<string, unknown> | null) =>
    found ? buildFoundEvidence(evidence, found, deps.nowIso()) : evidence;
  if (!result) {
    // Revisión 16-11 — siempre reintentable CON contador (antes, sin web encontrada, la fila
    // quedaba «en proceso» y se reintentaba sin límite cada vez que caducaba la marca).
    await deps.patchDispositionEvidence(row.id, (evidence) =>
      withRetryAttempt({
        ...(withFound(evidence) ?? {}),
        [CLAUDE_RESCUE_METADATA_KEY]: { ...buildRescueInProgress(deps.nowIso()), decision: 'retryable' },
      }),
    );
    return { tag: 'failed', cost: searchCost };
  }
  await logUsage(result, ctx.batchId, ctx.triggeredBy, deps);
  const cost = searchCost + (result.usage?.estimatedCostUsd ?? 0);

  // SOURCES-FREE-LAYER-OFFICIAL-SIZE-1 — tamaño ya medido por la fuente oficial.
  const official = withRequestedMinEmployees(
    officialSizeSignal({
      countryCode: row.country_code,
      fromFreeLayer: row.round_origin === 'free_source' || row.evidence?.tax_identifier_present === true,
      sizeUnfiltered: isSizeUnfiltered(row.evidence),
    }),
    ctx.requestedMinEmployees,
  );
  // Árbol: sin sector pedido; con su web propia encontrada y sin duplicado, vuelve a revisión.
  const treeOwnWebsite = isCorporateTreeRun(ctx) && !ctx.requestedIndustry && !!found;
  const decision = decideRescue(result, {
    icpMinEmployees: official.minEmployees,
    requestedIndustryName: ctx.requestedIndustry?.name ?? row.industry,
    ...(official.measured ? { sizeAlreadyConfirmed: true, officialSizeMeasured: true } : {}),
    ...(treeOwnWebsite ? { sectorNotRequested: true } : {}),
  });
  const decidedAt = deps.nowIso();
  // Una fila de Descartadas sólo vuelve si el SECTOR quedó confirmado (se descartó por eso),
  // o si es de OTRA industria UBITS (vuelve con la industria corregida, sin contar para la meta).
  // SOURCES-EC-CLOSE-2 — una del buscador gratuito descartada SÓLO por falta de web, con
  // la web ya encontrada y el tamaño medido por la fuente oficial: su industria viene de
  // la tabla oficial del país, no de Claude. Vuelve aunque Claude no confirme el sector
  // (con el aviso de sector sin confirmar, si lo hay).
  const officialFreeLayerWebOnly =
    official.measured && !!found && row.reason_code === DOMAIN_SEARCH_REASON_CODE;
  // Dueña 14-11 — descartada SÓLO por el tamaño que dio el proveedor (Lusha subestima,
  // p. ej. agroindustria con temporeros): si la IA comprueba ≥ mínimo, vuelve aunque el
  // sector no quede citado — ya pasó el filtro de sector del proveedor.
  const providerSizeRow = row.reason_code === PROVIDER_SIZE_REASON_CODE;
  const sizeOnlyRescued =
    providerSizeRow && decision.kind === 'admit' && decision.sizeConfirmed && !decision.sectorMismatchUnconfirmed;
  // Revisión 16-11 — la descartada por el tamaño del proveedor SÓLO vuelve si la IA midió
  // ≥ mínimo (antes bastaba con confirmar el sector y volvía sin tamaño medido).
  const sizeProven =
    !providerSizeRow || ((decision.kind === 'admit' || decision.kind === 'reassign') && decision.sizeConfirmed);
  const goesBack =
    sizeProven &&
    (decision.kind === 'reassign' ||
      (decision.kind === 'admit' &&
        (decision.sectorConfirmed || officialFreeLayerWebOnly || sizeOnlyRescued || treeOwnWebsite)));
  if (goesBack && options.overCap && decision.kind === 'admit') {
    return bankOverCapDisposition(bankRow, ctx, deps, { result, decision, decidedAt, cost, withFound });
  }
  // Dueña 14-11 (f2f36ff3: 14 de Consumo Masivo llevaron la búsqueda a 23 en revisión) —
  // en una búsqueda CON tope, una de OTRA industria no entra a revisión (no es lo que se
  // pidió y no debe pasar de 10): va al banco con su industria corregida. Sin tope
  // (Árbol, Competidores, Proveedores) sigue volviendo a revisión como antes.
  if (decision.kind === 'reassign' && ctx.deliveryCapped) {
    return bankOverCapDisposition(bankRow, ctx, deps, { result, decision, decidedAt, cost, withFound });
  }
  // Dueña 14-11 — de otra industria sin tamaño confirmado: no entra a revisión, pero es
  // viable para quien busque esa industria ⇒ al banco con su industria (no a Descartadas).
  const elsewhere = viableInOtherIndustry(result, decision, {
    icpMinEmployees: official.minEmployees,
    requestedIndustryName: ctx.requestedIndustry?.name ?? row.industry,
    ...(official.measured ? { sizeAlreadyConfirmed: true, officialSizeMeasured: true } : {}),
  });
  if (elsewhere && (!providerSizeRow || elsewhere.sizeConfirmed)) {
    return bankOverCapDisposition(bankRow, ctx, deps, { result, decision: elsewhere, recorded: decision, decidedAt, cost, withFound });
  }
  // Revisión 16-11 — otro escritor (continuación de Apollo, otra vuelta) pudo llenar la
  // búsqueda mientras la IA revisaba: se vuelve a contar en la base antes de admitir.
  if (goesBack && decision.kind === 'admit' && (await batchIsFullNow(ctx, deps))) {
    return bankOverCapDisposition(bankRow, ctx, deps, { result, decision, decidedAt, cost, withFound });
  }
  if (goesBack) {
    const baseOrigin =
      decision.kind === 'reassign'
        ? buildDispositionReassignOrigin(result, decision, official.minEmployees, decidedAt)
        : buildDispositionAdmissionOrigin(result, decision, official.minEmployees, decidedAt);
    // Las del buscador gratuito ya traen su número fiscal (send-to-review-core);
    // el resto lo busca en las fuentes oficiales con el sitio encontrado.
    const identity =
      row.evidence?.tax_identifier_present === true
        ? null
        : await lookUpRescueOfficialIdentity(deps.resolveOfficialIdentity, {
            name: found ? dispositionDisplayName(row) : row.name,
            website: found?.website ?? null,
            domain: found?.domain ?? row.domain,
            countryCode: row.country_code,
            country: null,
          });
    const origin = identity
      ? {
          ...baseOrigin,
          metadata: { ...baseOrigin.metadata, official_source_enrichment: identity.metadata },
          columns: { ...(baseOrigin.columns ?? {}), ...identity.columns },
        }
      : baseOrigin;
    const candidateId = await deps.admitDisposition(
      row.id,
      found
        ? {
            ...origin,
            metadata: {
              ...origin.metadata,
              [CLAUDE_DOMAIN_SEARCH_EVIDENCE_KEY]: buildFoundEvidence(null, found, decidedAt)[
                CLAUDE_DOMAIN_SEARCH_EVIDENCE_KEY
              ],
              ...(buildUnverifiedHintWebsiteVerification(found)
                ? { website_verification: buildUnverifiedHintWebsiteVerification(found) }
                : {}),
            },
            columns: { ...buildFoundWebsiteColumns(row, found), ...(origin.columns ?? {}) },
          }
        : origin,
    );
    if (candidateId) {
      admittedIds.push(candidateId);
      await markSent(deps, row.id, origin.metadata);
      return { tag: decision.kind === 'reassign' ? 'reassigned' : 'admitted', cost };
    }
    // Revisión 16-11 — no se pudo pasar a revisión: reintentable con contador y con la web
    // ya pagada guardada (antes quedaba «en proceso» y se volvía a pagar la búsqueda).
    await deps.patchDispositionEvidence(row.id, (evidence) =>
      withRetryAttempt({
        ...(withFound(evidence) ?? {}),
        [CLAUDE_RESCUE_METADATA_KEY]: { ...buildRescueInProgress(deps.nowIso()), decision: 'retryable' },
      }),
    );
    return { tag: 'failed', cost };
  }
  // Se queda en Descartadas: si Claude completó algo pero no el sector, no es un «admit».
  const staysDecision = decision.kind === 'admit' ? ({ kind: 'unchanged', why: 'sector_unknown' } as const) : decision;
  const saved = await deps.patchDispositionEvidence(row.id, (evidence) => {
    const stays = buildDispositionStaysEvidence(withFound(evidence), result, staysDecision, decidedAt);
    if (!official.measured) return stays;
    // Decidida YA con la regla del tamaño oficial: no se reintenta por ella.
    const rescue = stays[CLAUDE_RESCUE_METADATA_KEY] as Record<string, unknown> | undefined;
    return { ...stays, [CLAUDE_RESCUE_METADATA_KEY]: { ...(rescue ?? {}), [OFFICIAL_SIZE_RULE_MARKER]: true } };
  });
  return { tag: saved ? 'kept' : 'failed', cost };
}

/**
 * Dueña 14-11 — rescatada sin lugar en la búsqueda: al banco gratuito. Si no se puede
 * guardar (sin banco, sin macro, sin identidad o ya la tiene otro vendedor) se queda en
 * Descartadas con el veredicto de Claude, como cualquier fila revisada.
 */
async function bankOverCapDisposition(
  row: RescuableDispositionRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
  verdict: {
    result: CompanyClassificationResult;
    decision: Extract<RescueDecision, { kind: 'admit' } | { kind: 'reassign' }>;
    /** La decisión que queda registrada en la fila, si no es la misma (descarte por sector). */
    recorded?: RescueDecision;
    decidedAt: string;
    cost: number;
    withFound: (evidence: Record<string, unknown> | null) => Record<string, unknown> | null;
  },
): Promise<ItemOutcome> {
  const { result, decision, decidedAt, cost, withFound } = verdict;
  const target = deps.loadBatchBankTarget
    ? await deps.loadBatchBankTarget(ctx.batchId).catch(() => null)
    : null;
  // La de otra industria va al banco de SU industria (Consumo Masivo, no Agroindustria);
  // para ésa no hace falta leer el lote.
  const reassigned = decision.kind === 'reassign';
  const item =
    reassigned || target
      ? buildDispositionBankItem({
          row,
          result,
          decision,
          macroIndustryKey: reassigned
            ? resolveMacroIndustryKey({ slug: null, displayName: decision.industryName })
            : (target?.macroIndustryKey ?? null),
          industryName: reassigned ? decision.industryName : (ctx.requestedIndustry?.name ?? target?.industryName ?? null),
          decidedAt,
        })
      : null;
  const outcome = item && deps.depositToBank ? await deps.depositToBank(item).catch(() => 'failed' as const) : 'failed';
  const banked = outcome === 'deposited' || outcome === 'already_in_bank';
  const saved = await deps.patchDispositionEvidence(row.id, (evidence) => {
    const stays = buildDispositionStaysEvidence(withFound(evidence), result, verdict.recorded ?? decision, decidedAt);
    const rescue = stays[CLAUDE_RESCUE_METADATA_KEY] as Record<string, unknown> | undefined;
    return {
      ...stays,
      [CLAUDE_RESCUE_METADATA_KEY]: {
        ...(rescue ?? {}),
        ...(reassigned ? { banked_industry_name: decision.industryName } : {}),
        [BANK_WITH_FOUND_WEB_FIX]: true,
        over_delivery_cap: verdict.recorded === undefined,
        // Revisión 16-11 — un fallo del banco se reintenta (hasta BANK_MAX_ATTEMPTS): antes
        // quedaba definitivo y la empresa se quedaba en Descartadas para siempre.
        ...(banked
          ? { [BANKED_MARKER]: true, banked_at: decidedAt }
          : { bank_outcome: outcome, bank_attempts: bankAttemptsOf(evidence) + 1 }),
      },
    };
  });
  if (!saved) return { tag: 'failed', cost };
  return { tag: banked ? 'banked' : 'kept', cost };
}

/**
 * Dueña 14-11 — candidata que la IA sacó de revisión por ser de OTRA industria, pero
 * viable para esa industria: al banco con su macro. El descarte ya liberó su reclamo
 * (disparador de la 140); si otro vendedor la tiene, el banco no la acepta y queda en
 * Descartadas como antes. `true` = guardada (y marcada para salir de Descartadas).
 */
async function bankDiscardedCandidate(
  row: ClassifiableCandidateRow,
  ctx: RescueRunContext,
  deps: RescueBatchDeps,
  verdict: {
    result: CompanyClassificationResult;
    decision: Extract<RescueDecision, { kind: 'reassign' }>;
    decidedAt: string;
  },
): Promise<boolean> {
  if (!deps.depositToBank || !deps.patchDiscardedCandidate || !row.name) return false;
  const markBanked = deps.patchDiscardedCandidate;
  const item = buildDispositionBankItem({
    row: {
      id: row.id,
      batch_id: ctx.batchId,
      candidate_id: row.id,
      status: 'discarded',
      name: row.name,
      domain: row.domain,
      country_code: row.country_code,
      industry: row.industry ?? null,
      reason_code: 'claude_sector_mismatch',
      evidence: null,
      provider_identifier: row.tax_identifier ? `tax:${row.tax_identifier}` : null,
      source_primary: row.source_primary ?? null,
    },
    result: verdict.result,
    decision: verdict.decision,
    macroIndustryKey: resolveMacroIndustryKey({ slug: null, displayName: verdict.decision.industryName }),
    industryName: verdict.decision.industryName,
    decidedAt: verdict.decidedAt,
  });
  if (!item) return false;
  const outcome = await deps.depositToBank(item).catch(() => 'failed' as const);
  if (outcome !== 'deposited' && outcome !== 'already_in_bank') return false;
  return markBanked(row.id, (metadata) => {
    const rescue = (metadata?.[CLAUDE_RESCUE_METADATA_KEY] ?? {}) as Record<string, unknown>;
    return {
      metadata: {
        ...(metadata ?? {}),
        [CLAUDE_RESCUE_METADATA_KEY]: {
          ...rescue,
          [BANKED_MARKER]: true,
          banked_at: verdict.decidedAt,
          banked_industry_name: verdict.decision.industryName,
        },
      },
    };
  });
}

/**
 * Revisión 16-11 — ¿la búsqueda ya está en su tope AHORA? Se lee la base (otro escritor pudo
 * llenarla durante la vuelta). Sin tope o sin lectura: no está llena (la reserva ya cuidó).
 */
async function batchIsFullNow(ctx: RescueRunContext, deps: RescueBatchDeps): Promise<boolean> {
  if (!ctx.deliveryCapped || !deps.deliverySlots) return false;
  const free = await deps.deliverySlots(ctx.batchId).catch(() => null);
  return free !== null && free <= 0;
}

/** Marca final en la fila de Descartadas; un fallo sólo se registra (es informativo). */
async function markSent(deps: RescueBatchDeps, dispositionId: string, metadata: Record<string, unknown>) {
  const rescue = metadata[CLAUDE_RESCUE_METADATA_KEY];
  if (!deps.markDispositionSent || !rescue || typeof rescue !== 'object') return;
  try {
    await deps.markDispositionSent(dispositionId, rescue as Record<string, unknown>);
  } catch (err) {
    console.error('[claude-rescue] disposition mark failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * Descartes por sector YA guardados que encajan con UBITS → revisión con la
 * industria corregida. Sólo lee la clasificación guardada: costo cero.
 *
 * AGENT1-RESCUE-SLOTS-REQUESTED-INDUSTRY-1 — son de OTRA industria: no ocupan
 * los lugares de la búsqueda (antes sí, y dejaban fuera a las de la industria pedida).
 */
async function reassignStoredSectorMismatches(
  batchId: string,
  requestedIndustryName: string | null,
  deps: RescueBatchDeps,
  reopenedIds: string[],
): Promise<number> {
  if (!deps.loadSectorMismatchDiscards) return 0;
  let loaded: Awaited<ReturnType<NonNullable<RescueBatchDeps['loadSectorMismatchDiscards']>>>;
  try {
    loaded = await deps.loadSectorMismatchDiscards(batchId);
  } catch (err) {
    console.error('[claude-rescue] stored sector discards read failed:', err instanceof Error ? err.message : err);
    return 0;
  }
  let reassigned = 0;
  const decidedAt = deps.nowIso();
  if (deps.reopenDiscardedCandidate) {
    for (const row of loaded.candidates) {
      const saved = await deps.reopenDiscardedCandidate(row.id, (metadata) => {
        const decision = decideStoredReassignment({
          stored: metadata,
          requestedIndustryName,
          icpMinEmployees: readIcpThreshold(metadata),
          sizePassedIcpGate: icpGatePassed(metadata),
        });
        return decision ? buildStoredReassignCandidatePatch(metadata, decision, decidedAt) : null;
      });
      if (saved) {
        reopenedIds.push(row.id);
        reassigned++;
      }
    }
  }
  for (const row of loaded.dispositions) {
    if (row.status !== 'discarded' || row.candidate_id) continue;
    const decision = decideStoredReassignment({
      stored: row.evidence,
      requestedIndustryName: requestedIndustryName ?? row.industry,
      icpMinEmployees: DEFAULT_ICP_MIN_EMPLOYEES,
      sizePassedIcpGate: false,
    });
    if (!decision) continue;
    const origin = buildStoredReassignDispositionOrigin(row.evidence, decision, decidedAt);
    const candidateId = await deps.admitDisposition(row.id, origin);
    if (candidateId) {
      reopenedIds.push(candidateId);
      await markSent(deps, row.id, origin.metadata);
      reassigned++;
    }
  }
  return reassigned;
}

/**
 * Candidatos en revisión cuya clasificación GUARDADA ya demuestra que están bajo el
 * umbral ICP → Descartadas con la cita. Sólo lee lo guardado: costo cero.
 */
async function discardStoredSmallSizes(
  candidates: readonly ClassifiableCandidateRow[],
  deps: RescueBatchDeps,
): Promise<Set<string>> {
  const discardedIds = new Set<string>();
  const decidedAt = deps.nowIso();
  for (const row of candidates) {
    // Tamaño medido por la fuente oficial: una cifra guardada de Claude no la descarta.
    if (
      officialSizeSignal({
        countryCode: row.country_code,
        fromFreeLayer: row.source_primary === 'public_source',
        sizeUnfiltered: isSizeUnfiltered(row.metadata),
      }).measured
    ) {
      continue;
    }
    if (!storedSmallSizeDiscard(row.metadata, readIcpThreshold(row.metadata))) continue;
    const saved = await deps.patchCandidate(row.id, (metadata) => {
      const threshold = readIcpThreshold(metadata);
      const decision = storedSmallSizeDiscard(metadata, threshold);
      return decision ? buildStoredSmallSizeDiscardPatch(metadata, decision, threshold, decidedAt) : null;
    });
    if (saved) discardedIds.add(row.id);
  }
  return discardedIds;
}

/** Procesa en paralelo; deja de EMPEZAR ítems nuevos cuando `shouldStop()` es true. */
async function mapUntil<T, R>(items: readonly T[], limit: number, shouldStop: () => boolean, fn: (item: T) => Promise<R>) {
  const results: R[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length && !shouldStop()) {
        const item = items[next++];
        results.push(await fn(item));
      }
    }),
  );
  return results;
}

/**
 * AGENT1-FREE-LAYER-RESCUE-FIRST-1 — descartada del buscador gratuito sólo por
 * falta de web, con número fiscal oficial. Prod 07-10 (BO×Tecnología 84ddefb7):
 * Entel, ZTE, Garo… llegaron con NIT y sin web, Tavily llenó el lote hasta el tope y
 * el rescate nunca les buscó la web.
 */
export function isFreeSourceMissingDomainDisposition(
  row: Pick<RescuableDispositionRow, 'round_origin' | 'reason_code' | 'provider_identifier' | 'domain'>,
): boolean {
  return (
    row.round_origin === 'free_source' &&
    row.reason_code === 'missing_domain_final' &&
    !row.domain &&
    (row.provider_identifier ?? '').startsWith('tax:')
  );
}

export async function rescueBatchWithClaude(
  params: Parameters<typeof rescueBatchWithClaudeUnlocked>[0],
  deps: RescueBatchDeps,
): Promise<RescueBatchSummary> {
  // Revisión 16-11 — una sola vuelta por búsqueda a la vez (migración 167). Sin la
  // migración aplicada (`unavailable`) se sigue como antes.
  const lease = deps.acquireBatchLease ? await deps.acquireBatchLease(params.batchId).catch(() => 'unavailable' as const) : 'unavailable';
  if (lease === 'busy') return { ok: false, error: 'in_progress', detail: 'Ya hay una vuelta del rescate en esta búsqueda.' };
  try {
    return await rescueBatchWithClaudeUnlocked(params, deps);
  } finally {
    if (lease === 'acquired') await deps.releaseBatchLease?.(params.batchId).catch(() => undefined);
  }
}

async function rescueBatchWithClaudeUnlocked(
  params: {
    batchId: string;
    triggeredBy: string | null;
    /** Tiempo para EMPEZAR empresas nuevas; por defecto RESCUE_RUN_DEADLINE_MS. */
    deadlineMs?: number;
    /** Lote del piloto «Claude busca empresas»: revisar también los que no traen completitud. */
    includeUnassessed?: boolean;
    /**
     * AGENT1-FREE-LAYER-RESCUE-FIRST-1 — revisar SÓLO las descartadas sin web del
     * buscador gratuito con número fiscal (round_origin free_source,
     * missing_domain_final, `tax:`), nada de candidatas ni de Apollo/Tavily. Para la
     * pasada que corre ANTES de Tavily dentro de la búsqueda.
     */
    onlyFreeSourceMissingDomain?: boolean;
    /**
     * Dueña 14-12 — completar lo ya importado: topes del lote para ESTA corrida (gasto en
     * Claude y búsquedas de web). Sólo los usa el script autorizado; por defecto los de siempre.
     */
    batchCostCapUsd?: number;
    maxDomainSearches?: number;
  },
  deps: RescueBatchDeps,
): Promise<RescueBatchSummary> {
  const deadlineMs = params.deadlineMs ?? RESCUE_RUN_DEADLINE_MS;
  const active = await deps.resolveActiveModel();
  if ('error' in active) return { ok: false, error: 'model_not_configured', detail: active.error };
  if (!(await deps.checkQuota()).allowed) return { ok: false, error: 'quota_exhausted' };

  let catalog: ClassifierCatalogIndustry[];
  let candidates: ClassifiableCandidateRow[];
  let dispositions: RescuableDispositionRow[];
  try {
    catalog = await deps.loadCatalog();
  } catch (err) {
    return { ok: false, error: 'catalog_unavailable', detail: err instanceof Error ? err.message : String(err) };
  }
  if (catalog.length === 0) return { ok: false, error: 'catalog_unavailable', detail: 'empty_catalog' };
  try {
    [candidates, dispositions] = await Promise.all([
      deps.loadReviewCandidates(params.batchId),
      deps.loadDispositions(params.batchId),
    ]);
  } catch (err) {
    return { ok: false, error: 'load_failed', detail: err instanceof Error ? err.message : String(err) };
  }

  const includeUnassessed =
    params.includeUnassessed === true ||
    (deps.loadBatchHasClaudeCompanySearch
      ? await deps.loadBatchHasClaudeCompanySearch(params.batchId).catch(() => false)
      : false);
  const startedMs = deps.nowMs();
  const onlyFreeSource = params.onlyFreeSourceMissingDomain === true;
  const requestedMinEmployees = resolveRequestedMinEmployees(
    deps.loadBatchAdditionalCriteria ? await deps.loadBatchAdditionalCriteria(params.batchId).catch(() => null) : null,
  );
  const storedSizeDiscards = onlyFreeSource ? new Set<string>() : await discardStoredSmallSizes(candidates, deps);
  const work: WorkItem[] = [
    ...(onlyFreeSource ? [] : candidates)
      .filter((row) => !storedSizeDiscards.has(row.id))
      .filter((row) =>
        needsCandidateRescue(row, startedMs, { includeUnassessed, requestedMinEmployees, canSearchWebsite: !!deps.domainSearch }),
      )
      .map((row) => ({ kind: 'candidate' as const, row })),
    ...dispositions
      .filter((row) => !onlyFreeSource || isFreeSourceMissingDomainDisposition(row))
      .filter((row) => needsDispositionRescue(row, startedMs, !!deps.domainSearch))
      .sort(byOfficialWorkforceDesc)
      .map((row) => ({ kind: 'disposition' as const, row })),
  ];
  const thisRun = work.slice(0, RESCUE_MAX_COMPANIES_PER_RUN);
  const requestedIndustryId = await deps.loadBatchIndustryId(params.batchId).catch(() => null);
  // AGENT1-DELIVERY-CAP-HARD-1 — si no se puede leer, el rescate sigue como antes.
  const freeSlots = deps.deliverySlots ? await deps.deliverySlots(params.batchId).catch(() => null) : null;
  const requestedCatalogIndustry = catalog.find((i) => i.industryId === requestedIndustryId) ?? null;
  const ctx: RescueRunContext = {
    fiscalIdentityCandidateIds: [],
    batchId: params.batchId,
    requestedMinEmployees,
    triggeredBy: params.triggeredBy,
    catalog,
    active,
    requestedIndustry: requestedCatalogIndustry
      ? { id: requestedCatalogIndustry.industryId, name: requestedCatalogIndustry.industryName }
      : null,
    halt: { accountError: false },
    companyDeadlineAtMs: startedMs + deadlineMs + RESCUE_COMPANY_GRACE_MS,
    slots: { remaining: freeSlots === null ? Number.POSITIVE_INFINITY : Math.max(0, freeSlots) },
    deliveryCapped: freeSlots !== null,
    groupDomains: new Set(
      (deps.loadBatchGroupDomains ? await deps.loadBatchGroupDomains(params.batchId).catch(() => []) : []).map((d) =>
        d.toLowerCase(),
      ),
    ),
    corporateTree: deps.loadBatchIsCorporateTree
      ? await deps.loadBatchIsCorporateTree(params.batchId).catch(() => false)
      : false,
  };
  const admittedIds: string[] = [];
  // AUDIT-A1-WS7 — tope acumulado por lote (todas las corridas del rescate).
  const spentBefore = deps.loadBatchRescueSpentUsd
    ? await deps.loadBatchRescueSpentUsd(params.batchId).catch(() => null)
    : null;
  let spentThisRun = 0;
  // 21-10 — sin lectura del gasto anterior cuenta al menos el de ESTA corrida (antes, con
  // `null`, la corrida no tenía tope alguno, contra lo que dice `loadBatchRescueSpentUsd`).
  const importCaps =
    params.batchCostCapUsd === undefined && deps.loadBatchImportCaps
      ? await deps.loadBatchImportCaps(params.batchId).catch(() => null)
      : null;
  const batchCostCap = params.batchCostCapUsd ?? importCaps?.costUsd ?? RESCUE_BATCH_MAX_COST_USD;
  const batchBudgetReached = () => (spentBefore ?? 0) + spentThisRun >= batchCostCap;
  // 21-10 — tope de búsquedas del sitio por lote (todas las corridas).
  const searchesBefore = deps.loadBatchDomainSearchCount
    ? await deps.loadBatchDomainSearchCount(params.batchId).catch(() => null)
    : null;
  ctx.domainSearches = { before: searchesBefore ?? 0, thisRun: 0 };
  const maxDomainSearches = params.maxDomainSearches ?? importCaps?.domainSearches;
  if (maxDomainSearches !== undefined) ctx.maxDomainSearches = maxDomainSearches;
  const storedReassigned = onlyFreeSource
    ? 0
    : ctx.deliveryCapped
      ? // Revisión 16-11 — en una búsqueda con tope, la de otra industria no entra a revisión
        // (antes las guardadas se reabrían sin mirar el tope de 10).
        0
      : await reassignStoredSectorMismatches(params.batchId, ctx.requestedIndustry?.name ?? null, deps, admittedIds);

  const outcomes = await mapUntil(
    thisRun,
    RESCUE_CONCURRENCY,
    () => ctx.halt.accountError || deps.nowMs() - startedMs >= deadlineMs || batchBudgetReached(),
    async (item) => {
      const outcome = await (item.kind === 'candidate'
        ? rescueCandidateFreeingSlot(item.row, ctx, deps)
        : rescueDispositionWithinCap(item.row, ctx, deps, admittedIds));
      spentThisRun += outcome.cost;
      return outcome;
    },
  );

  // «Una empresa, un vendedor»: si otro vendedor ya la tiene, el reclamo la marca duplicada.
  // AGENT1-CLAIMS-IDENTITY-DOMAIN-CROSSCHECK-1 — también los vivos que ganaron NIT:
  // lo que ya tenían reclamado cuenta como suyo y sólo se agrega el fiscal.
  const toClaim = [...new Set([...admittedIds, ...(ctx.fiscalIdentityCandidateIds ?? [])])];
  if (toClaim.length > 0) await deps.claimIdentities(params.batchId, toClaim);

  const count = (tag: ItemOutcome['tag']) => outcomes.filter((o) => o.tag === tag).length;
  return {
    ok: true,
    candidatesCompleted: count('completed'),
    candidatesDiscarded: count('discarded') + storedSizeDiscards.size,
    candidatesUnchanged: count('unchanged'),
    dispositionsAdmitted: count('admitted'),
    dispositionsKept: count('kept'),
    reassigned: count('reassigned') + storedReassigned,
    failed: count('failed'),
    remaining: work.length - outcomes.filter((o) => o.tag !== 'skipped').length,
    estimatedCostUsd: Math.round(outcomes.reduce((acc, o) => acc + o.cost, 0) * 1_000_000) / 1_000_000,
    dispositionsCapped: count('capped'),
    dispositionsBanked: count('banked'),
    ...(batchBudgetReached() ? { batchBudgetReached: true } : {}),
    ...(importCaps ? { batchCostCapUsd: batchCostCap } : {}),
    ...(count('search_capped') > 0 ? { dispositionsSearchCapped: count('search_capped') } : {}),
  };
}
