/**
 * prepaid-bank-draw.server.ts — el banco como PRIMERA fuente de la búsqueda.
 *
 * AGENT1-COMPANY-BANK-FIRST-1. Decisión de la dueña (2026-10-02): «el banco debe
 * funcionar antes que todo, es la primera fuente gratuita». Orden de la búsqueda:
 *
 *   1. banco  →  2. capa gratuita (registros por país)  →  3. Tavily-primero
 *   →  4. Apollo  →  5. Lusha
 *
 * Qué hace, sin gastar un crédito:
 *
 *   · saca del banco del país × macro hasta el tope de entrega (listas primero);
 *   · las filas con el candidato completo (`pipeline_candidate_v1`) se vuelven a
 *     comprobar contra SellUp/HubSpot (lectura) y las escribe el escritor de
 *     siempre en el lote de la búsqueda: novedad, propiedad, país, valla de
 *     identidad del lote y reclamo global («una empresa, un vendedor») corren ahí;
 *   · el escritor NO sella el estado del lote (`holdBatchStatus`): las piernas
 *     siguientes lo siguen pudiendo adoptar;
 *   · las que cuentan para la meta (medidas por el escritor, nunca por la etiqueta
 *     del banco) bajan el hueco: si lo cierran, no corre ninguna pierna de pago;
 *   · las filas que sólo traen evidencia de Apollo se devuelven al banco: las saca
 *     la ronda 1 de Apollo, que sabe reconstruirlas;
 *   · se cierra la extracción (asignada / devuelta / invalidada).
 *
 * Nunca lanza: un banco caído o apagado deja la búsqueda exactamente como antes.
 */

import { randomUUID } from 'node:crypto';

import { checkCompanyDuplicate } from '@/server/agents/prospecting-toolkit/duplicate-checker';
import { getCatalogContext } from '@/server/agents/prospecting-toolkit/catalog-context-retriever';
import { normalizeDomain } from '@/server/agents/prospecting-toolkit/normalization';
import { writeProspectingCandidates } from '@/server/agents/prospecting-toolkit/candidate-writer';
import { buildTavilyOfficialIdentityEnricher } from '@/server/agents/prospecting-toolkit/tavily-official-identity.server';
import type {
  CandidateRelationshipEvidence,
  CandidateWriterOutput,
  DuplicateCheckInput,
  DuplicateCheckResult,
  ProspectingPipelineCandidate,
  ProspectingPipelineOutput,
} from '@/server/agents/prospecting-toolkit/types';
import { resolveMaxDeliveredCandidates } from '@/modules/prospect-batches/delivery-cap';
import { isAgent1ClaudeRescueEnabled } from '@/lib/feature-flags.server';
import {
  APOLLO_BANK_DRAW_PER_RUN,
  APOLLO_BANK_RESERVE_SECONDS,
  planBankSettlement,
  readApolloBankEvidence,
  type DrawnBankCompany,
} from './apollo-company-bank-bridge';
import { resolveApolloCompanyBankPort, type ApolloCompanyBankPort } from './apollo-company-bank-port.server';
import type { CompanyBankSettleItem } from './company-bank-types';
import { readBankPipelineCandidate } from './pipeline-candidate-bank-payload';

/** Clave de la metadata del lote donde el banco deja constancia. */
export const COMPANY_BANK_FIRST_METADATA_KEY = 'company_bank_first';

/**
 * AGENT1-BANK-FIRST-CLAUDE-INLINE-1 — ventana para que Claude revise lo que el
 * banco acaba de escribir, ANTES de decidir si pagar Tavily/Apollo/Lusha. La
 * misma que usa Tavily-primero.
 */
export const BANK_FIRST_CLAUDE_WINDOW_MS = 60_000;

export type BankFirstDrawInput = {
  countryCode: string;
  countryName: string;
  macroIndustryKey: string | null;
  requestedTarget: number;
  requestedByUserId: string;
  /** El lote de la búsqueda, resuelto perezosamente (sólo si hay algo que escribir). */
  resolveBatchId: () => Promise<string>;
  /**
   * AUDIT-A1-WS7 — subindustrias que pidió la búsqueda. Viajan a la entrada del
   * escritor para que una empresa genérica del banco NO cuente para la meta sin
   * confirmar la subindustria (antes iba `subindustries: []` y el banco cerraba la
   * meta con empresas de la macro). Ausente ⇒ búsqueda sectorial de siempre.
   */
  subindustries?: readonly string[];
  /**
   * «Competidores de una empresa» — cuántas sacar del banco para elegir (en vez
   * del tope de entrega): se saca más porque sólo unas pocas le compiten a la
   * referencia; las no elegidas vuelven al banco.
   */
  drawLimit?: number;
  /**
   * «Competidores de una empresa» — elige, de lo que salió del banco, cuáles
   * entran al lote (índices de `candidates`) y con qué relación. `null` ⇒ no se
   * pudo elegir y no entra NINGUNA. Las no elegidas vuelven al banco. Ausente en
   * cualquier otra búsqueda: entra todo, como siempre.
   */
  selectCandidates?: (
    candidates: readonly ProspectingPipelineCandidate[],
  ) => Promise<ReadonlyArray<{ index: number; relationshipEvidence: CandidateRelationshipEvidence }> | null>;
};

export type BankFirstContribution = {
  batchId: string | null;
  /** Filas escritas en el lote. */
  persistedCount: number;
  /** De ellas, las que cuentan para la meta (medido por el escritor). */
  acceptedCount: number;
  telemetry: Record<string, unknown>;
};

export type BankFirstDrawer = (input: BankFirstDrawInput) => Promise<BankFirstContribution>;

export type BankFirstWriteInput = {
  batchId: string;
  candidates: ProspectingPipelineCandidate[];
  countryCode: string;
  countryName: string;
  requestedTarget: number;
  requestedByUserId: string;
  metadata: Record<string, unknown>;
  /** AUDIT-A1-WS7 — subindustrias pedidas por la búsqueda (ver `BankFirstDrawInput`). */
  subindustries?: readonly string[];
  /**
   * AGENT1-DELIVERY-CAP-HARD-1 — origen de estas filas: `'apollo'` (escritas como
   * de Apollo, como siempre) o `null` (sobrante de una búsqueda web: Tavily o Claude).
   */
  candidateProvenance: 'apollo' | null;
};

export type BankFirstDeps = {
  port: ApolloCompanyBankPort | null;
  /** Nombre visible de la industria de la búsqueda (para la entrada del escritor). */
  industryName: string;
  checkDuplicate: (input: DuplicateCheckInput) => Promise<DuplicateCheckResult>;
  write: (input: BankFirstWriteInput) => Promise<CandidateWriterOutput>;
  resolveCap: () => number | null;
  newDrawId: () => string;
  /**
   * AGENT1-BANK-FIRST-CLAUDE-INLINE-1 — revisión de Claude del lote, en línea.
   * Lo del banco casi nunca cuenta al escribirse: el sector y el tamaño los
   * confirma Claude. Sin esto la búsqueda decidía pagar antes de esa revisión
   * (medido 05-10, Chile × Salud, 0f60a313: 3 del banco contaron 2 min después,
   * con Apollo + Tavily + Claude ya pagados). `true` ⇒ revisó.
   */
  reviewInline?: (input: { batchId: string; triggeredBy: string; windowMs: number }) => Promise<boolean>;
  /**
   * SOURCES-CL-BANK-OFFICIAL-IDENTITY-1 — vuelve a buscar el número fiscal oficial
   * de lo que sale del banco SIN identidad fuerte. Lo guardado lleva la búsqueda
   * del día en que entró al banco: Prod 06-10 (Chile × Salud, 5bbae7eb), 10
   * empresas guardadas el 05-10 a las 14:28 salieron sin RUT aunque el SII ya
   * tenía «MUNICIPALIDAD DE CERRO NAVIA» o «MUNICIPALIDAD DE CASABLANCA»
   * (los alias de organismos públicos entraron a las 18:02). Fail-open.
   */
  refreshOfficialIdentity?: (
    candidates: ProspectingPipelineCandidate[],
    context: { countryCode: string; countryName: string },
  ) => Promise<ProspectingPipelineCandidate[]>;
};

/**
 * ¿Hay que volver a buscar el número fiscal? Sólo si lo guardado NO trae una
 * identidad fuerte. Devuelve el candidato sin la búsqueda vieja (para que el
 * paso de identidad oficial lo vuelva a mirar), o `null` si no hace falta.
 */
export function withoutStaleOfficialIdentity(
  candidate: ProspectingPipelineCandidate,
): ProspectingPipelineCandidate | null {
  if (candidate.officialSourceIdentity?.strongIdentityAvailable === true) return null;
  return { ...candidate, officialSourceIdentity: undefined };
}

/** Vuelve a buscar la identidad de lo que no la trae fuerte; el resto queda igual. */
async function refreshBankOfficialIdentity(
  deps: BankFirstDeps,
  candidates: ProspectingPipelineCandidate[],
  context: { countryCode: string; countryName: string },
): Promise<ProspectingPipelineCandidate[]> {
  if (!deps.refreshOfficialIdentity) return candidates;
  const stale = candidates
    .map((candidate, index) => ({ index, fresh: withoutStaleOfficialIdentity(candidate) }))
    .filter((entry): entry is { index: number; fresh: ProspectingPipelineCandidate } => entry.fresh !== null);
  if (stale.length === 0) return candidates;
  try {
    const refreshed = await deps.refreshOfficialIdentity(
      stale.map((entry) => entry.fresh),
      context,
    );
    const out = [...candidates];
    stale.forEach((entry, i) => {
      const next = refreshed[i];
      // Sin nada nuevo, se queda lo que traía (incluida su búsqueda vieja).
      if (next?.officialSourceIdentity) out[entry.index] = next;
    });
    return out;
  } catch {
    return candidates;
  }
}

type UsableBankEntry = {
  id: string;
  domain: string;
  candidate: ProspectingPipelineCandidate;
  provenance: 'apollo' | null;
};

/**
 * «Competidores» — deja en `usable` sólo lo elegido (con su relación) y devuelve
 * el resto al banco. Sin `selectCandidates` no toca nada. Muta las dos listas
 * locales de `drawBankFirst` a propósito (son suyas).
 */
async function applyBankSelection(
  input: BankFirstDrawInput,
  usable: UsableBankEntry[],
  closing: CompanyBankSettleItem[],
): Promise<{ notSelected: number; failed: boolean }> {
  if (!input.selectCandidates || usable.length === 0) return { notSelected: 0, failed: false };
  const picked = await input.selectCandidates(usable.map((entry) => entry.candidate)).catch(() => null);
  const byIndex = new Map((picked ?? []).map((item) => [item.index, item.relationshipEvidence]));
  const kept: UsableBankEntry[] = [];
  usable.forEach((entry, index) => {
    const relationshipEvidence = byIndex.get(index);
    if (relationshipEvidence) kept.push({ ...entry, candidate: { ...entry.candidate, relationshipEvidence } });
    else closing.push({ id: entry.id, outcome: 'released' });
  });
  const notSelected = usable.length - kept.length;
  usable.splice(0, usable.length, ...kept);
  return { notSelected, failed: picked === null };
}

const nothing = (telemetry: Record<string, unknown>): BankFirstContribution => ({
  batchId: null,
  persistedCount: 0,
  acceptedCount: 0,
  telemetry,
});

/** La entrada mínima del escritor para filas que ya pasaron por un proveedor antes. */
export function buildBankPipelineOutput(input: {
  industryName: string;
  countryCode: string;
  countryName: string;
  requestedTarget: number;
  candidates: ProspectingPipelineCandidate[];
  /**
   * AGENT1-DELIVERY-CAP-HARD-1 — `'tavily'` para lo que guardó una búsqueda web: el
   * escritor la escribe como web (y la mide por la ruta de Tavily), no como Apollo.
   * Ausente ⇒ Apollo, como siempre.
   */
  provider?: 'apollo_organizations' | 'tavily';
  /**
   * AUDIT-A1-WS7 — subindustrias que pidió la búsqueda: el escritor las lee de aquí
   * (`requestedSubindustriesForTarget`) para no contar hacia la meta lo que no la
   * confirma. Ausente ⇒ `[]` (búsqueda sectorial), como antes.
   */
  subindustries?: readonly string[];
}): ProspectingPipelineOutput {
  const provider = input.provider ?? 'apollo_organizations';
  return {
    input: {
      country: input.countryName,
      countryCode: input.countryCode,
      industry: input.industryName,
      webSearchProvider: provider,
      mode: 'multi_query',
      targetCount: input.requestedTarget,
      subindustries: [...(input.subindustries ?? [])],
    },
    catalogContext: getCatalogContext({
      country: input.countryName,
      countryCode: input.countryCode,
      industry: input.industryName,
      searchDepth: 'standard',
    }),
    searchQuery: 'company_bank',
    webSearch: {
      provider,
      query: 'company_bank',
      results: [],
      resultsCount: 0,
      skipped: true,
      skipReason: 'company_bank_first',
      estimatedCostUsd: 0,
    },
    candidates: input.candidates,
    summary: {
      requested: input.requestedTarget,
      searched: 0,
      returned: input.candidates.length,
      highQualityNew: 0,
      needsReview: input.candidates.length,
      duplicates: 0,
      insufficientData: 0,
      discarded: 0,
      unchecked: 0,
    },
    warnings: [],
    metadata: {
      pipelineVersion: 'company-bank-first-1',
      // 🔴 AGENT1-BANK-FIRST-MEASURES-TARGET-1 — las filas del banco SON de Apollo.
      // El escritor sólo captura los campos de empresa y mide «cuenta para la
      // meta» (`target_completeness`) en la ruta de Apollo
      // (`isApolloCompanyDiscoveryPath`). Con 'company_bank' las filas quedaban
      // sin medir, el banco aportaba 0 aceptadas y la corrida pagaba Apollo,
      // Tavily y Claude igual (medido 05-10, Chile × Salud, lote d92a12ec).
      provider,
      search_mode: 'company_bank_first',
    },
  } as ProspectingPipelineOutput;
}

/** Lo que la búsqueda necesita de las escrituras del banco, sumado. */
function combineBankWrites(outputs: readonly CandidateWriterOutput[]): {
  candidatesCreated: number;
  persistence: { completeValidCandidates: number } | null;
  deliveryCappedCompanies: CandidateWriterOutput['deliveryCappedCompanies'];
} {
  return {
    candidatesCreated: outputs.reduce((acc, o) => acc + Math.max(0, o.candidatesCreated ?? 0), 0),
    persistence: outputs.some((o) => o.persistence)
      ? { completeValidCandidates: outputs.reduce((acc, o) => acc + Math.max(0, o.persistence?.completeValidCandidates ?? 0), 0) }
      : null,
    deliveryCappedCompanies: outputs.flatMap((o) => o.deliveryCappedCompanies ?? []),
  };
}

export function createBankFirstDrawer(deps: BankFirstDeps): BankFirstDrawer {
  return async (input) => {
    try {
      return await drawBankFirst(deps, input);
    } catch (err) {
      console.error('[company-bank-first] draw failed (non-critical):', err);
      return nothing({ status: 'error' });
    }
  };
}

async function drawBankFirst(deps: BankFirstDeps, input: BankFirstDrawInput): Promise<BankFirstContribution> {
  const { port } = deps;
  if (!port || !input.macroIndustryKey || !input.countryCode) return nothing({ status: 'not_attempted' });

  const drawId = deps.newDrawId();
  const limit = input.drawLimit ?? deps.resolveCap() ?? APOLLO_BANK_DRAW_PER_RUN;
  const draw = await port.store.draw({
    countryCode: input.countryCode,
    macroIndustryKey: input.macroIndustryKey,
    limit,
    tiers: ['ready', 'to_complete'],
    reserveSeconds: APOLLO_BANK_RESERVE_SECONDS,
    drawId,
  });
  if (draw.status !== 'ok') return nothing({ status: 'unavailable', reason: draw.reason });

  const closing: CompanyBankSettleItem[] = [];
  const usable: UsableBankEntry[] = [];
  for (const company of draw.companies) {
    const candidate = readBankPipelineCandidate(company.payload);
    const domain = candidate?.domain ? normalizeDomain(candidate.domain) : null;
    if (candidate && domain) {
      // AGENT1-DELIVERY-CAP-HARD-1 — lo que guardó una búsqueda web vuelve como web.
      usable.push({ id: company.id, domain, candidate, provenance: company.sourceProvider === 'apollo' ? 'apollo' : null });
    } else if (readApolloBankEvidence(company)) {
      // Sólo evidencia de Apollo: la ronda 1 de Apollo sabe reconstruirla.
      closing.push({ id: company.id, outcome: 'released' });
    } else {
      closing.push({ id: company.id, outcome: 'invalidated', reason: 'unreadable_payload' });
    }
  }

  const releasedForApollo = closing.filter((item) => item.outcome === 'released').length;
  const drawnUsable = usable.length;
  const selection = await applyBankSelection(input, usable, closing);
  const baseTelemetry = {
    status: 'ok',
    drawn: draw.companies.length,
    usable: drawnUsable,
    released_for_apollo: releasedForApollo,
    unreadable: closing.length - releasedForApollo - selection.notSelected,
    ...(input.selectCandidates ? { selected: usable.length, not_selected: selection.notSelected, selection_failed: selection.failed } : {}),
  };

  if (usable.length === 0) {
    if (closing.length > 0) await port.store.settle(drawId, closing);
    return nothing(baseTelemetry);
  }

  // Lo guardado puede haber cambiado: SellUp/HubSpot se vuelven a mirar (lectura).
  const refreshed = await Promise.all(
    usable.map(async (entry) => {
      const duplicateCheck = await deps
        .checkDuplicate({
          name: entry.candidate.name,
          website: entry.candidate.website ?? null,
          domain: entry.candidate.domain ?? null,
          country: entry.candidate.country ?? null,
          countryCode: entry.candidate.countryCode ?? null,
        })
        // FEEDBACK 11-12 (auditoría) — si no se pudo volver a mirar, NO se da por buena la
        // comprobación vieja (del día que entró al banco): queda como «error» y el
        // escritor la trata como no verificada, igual que cualquier fallo de HubSpot.
        .catch((err): DuplicateCheckResult | null => {
          console.error('[bank-draw] recomprobación de duplicados falló:', err);
          const stale = entry.candidate.duplicateCheck ?? null;
          return stale
            ? { ...stale, status: 'error', errors: [...(stale.errors ?? []), 'bank_recheck_failed'] }
            : null;
        });
      return { ...entry.candidate, duplicateCheck } as ProspectingPipelineCandidate;
    }),
  );
  const withIdentity = await refreshBankOfficialIdentity(deps, refreshed, {
    countryCode: input.countryCode,
    countryName: input.countryName,
  });
  // `refreshBankOfficialIdentity` conserva el orden: cada candidato sigue con su origen.
  const provenanceOf = usable.map((entry) => entry.provenance);

  let batchId: string;
  try {
    batchId = await input.resolveBatchId();
  } catch {
    await port.store.settle(drawId, [
      ...closing,
      ...usable.map((entry) => ({ id: entry.id, outcome: 'released' as const })),
    ]);
    return nothing({ ...baseTelemetry, status: 'batch_unavailable' });
  }

  // AGENT1-DELIVERY-CAP-HARD-1 — una escritura por origen (Apollo primero, como
  // siempre); la segunda ya cuenta lo que dejó la primera para el tope.
  const metadata = { [COMPANY_BANK_FIRST_METADATA_KEY]: { ...baseTelemetry, draw_id: drawId } };
  const groups: Array<{ provenance: 'apollo' | null; candidates: ProspectingPipelineCandidate[] }> = [
    { provenance: 'apollo', candidates: withIdentity.filter((_, i) => provenanceOf[i] === 'apollo') },
    { provenance: null, candidates: withIdentity.filter((_, i) => provenanceOf[i] !== 'apollo') },
  ];
  const outputs: CandidateWriterOutput[] = [];
  let writeError: string | null = null;
  for (const group of groups) {
    if (group.candidates.length === 0) continue;
    // AUDIT-HARDENING-1 — si el escritor lanza, lo tomado del banco NO se queda
    // reservado hasta vencer: se corta aquí y el cierre de abajo lo liquida contra
    // lo que de verdad quedó en la base (lo no escrito vuelve al banco).
    try {
      outputs.push(
        await deps.write({
          batchId,
          candidates: group.candidates,
          countryCode: input.countryCode,
          countryName: input.countryName,
          requestedTarget: input.requestedTarget,
          requestedByUserId: input.requestedByUserId,
          metadata,
          candidateProvenance: group.provenance,
          ...(input.subindustries && input.subindustries.length > 0 ? { subindustries: input.subindustries } : {}),
        }),
      );
    } catch (err) {
      writeError = err instanceof Error ? err.message.slice(0, 200) : String(err);
      console.error('[company-bank-first] la escritura falló; se liquida lo que quedó en la base:', writeError);
      break;
    }
  }
  const written = combineBankWrites(outputs);

  const persistedCount = Math.max(0, written.candidatesCreated ?? 0);
  let acceptedCount = Math.min(
    Math.max(0, written.persistence?.completeValidCandidates ?? 0),
    persistedCount,
  );

  const drawn: DrawnBankCompany[] = usable.map((entry) => ({ bankId: entry.id, domain: entry.domain }));

  // Claude revisa ANTES de que la búsqueda decida pagar, sólo si el banco
  // escribió algo y todavía no cierra la meta. Se vuelve a contar en la base.
  let claudeReviewed = false;
  let acceptedAfterClaude: number | null = null;
  if (persistedCount > 0 && acceptedCount < input.requestedTarget && deps.reviewInline) {
    claudeReviewed = await deps
      .reviewInline({ batchId, triggeredBy: input.requestedByUserId, windowMs: BANK_FIRST_CLAUDE_WINDOW_MS })
      .catch(() => false);
    if (claudeReviewed) {
      acceptedAfterClaude = await port
        .countAcceptedByDomain(batchId, drawn.map((entry) => entry.domain))
        .catch(() => null);
      if (acceptedAfterClaude !== null) {
        acceptedCount = Math.max(acceptedCount, Math.min(acceptedAfterClaude, persistedCount));
      }
    }
  }
  const persistedByDomain = await port.readPersistedCandidateIdsByDomain(
    batchId,
    drawn.map((entry) => entry.domain),
  );
  // AUDIT-HARDENING-1 — si el escritor lanzó, lo que no quedó en la base no fue
  // rechazado por inválido: no llegó a escribirse. Vuelve al banco (`released`),
  // no se invalida.
  const releaseUnwrittenOnWriteError = (item: CompanyBankSettleItem): CompanyBankSettleItem =>
    writeError !== null && item.outcome === 'invalidated' ? { id: item.id, outcome: 'released' } : item;
  const settleItems: CompanyBankSettleItem[] = [
    ...closing,
    ...(persistedByDomain === null
      ? []
      : planBankSettlement({
          batchId,
          drawn,
          persistedCandidateIdByDomain: persistedByDomain,
          cappedDomains: new Set(
            (written.deliveryCappedCompanies ?? [])
              .map((company) => (company.domain ? normalizeDomain(company.domain) : null))
              .filter((domain): domain is string => domain !== null),
          ),
        }).map(releaseUnwrittenOnWriteError)),
  ];
  const settled = settleItems.length > 0 ? await port.store.settle(drawId, settleItems) : null;

  return {
    batchId,
    persistedCount,
    acceptedCount,
    telemetry: {
      ...baseTelemetry,
      delivered: persistedCount,
      accepted_for_target: acceptedCount,
      claude_reviewed: claudeReviewed,
      accepted_after_claude: acceptedAfterClaude,
      // El estado sigue diciendo `error` (contrato de siempre), pero ahora lo tomado
      // ya quedó liquidado en `settle` en vez de esperar a vencer.
      ...(writeError ? { status: 'error', write_error: writeError } : {}),
      settle: settled?.status === 'ok'
        ? { assigned: settled.assigned, released: settled.released, invalidated: settled.invalidated, ignored: settled.ignored }
        : settled === null
          ? null
          : { status: settled.status },
    },
  };
}

/** El banco primero tal como corre en Producción. `null` ⇒ banco apagado o sin cliente. */
export function resolveProductionBankFirstDrawer(
  industryName: string,
  options: {
    /**
     * `false` ⇒ el banco NO hace su propia revisión de Claude. Se usa cuando
     * Tavily-primero va a correr: su revisión en línea ya cubre todo el lote
     * (banco incluido) y una segunda pasada gastaría tiempo del límite de la
     * búsqueda y dejaría a Apollo sin margen (acuerdo con la sesión Tavily, 05-10).
     */
    reviewInline?: boolean;
    /** Dueña 14-11 — el tope de 10 por búsqueda es de «Empresas por criterios»: Competidores y Proveedores entregan todo lo que encuentran (como el árbol). */
    uncapped?: boolean;
  } = {},
): BankFirstDrawer | null {
  const port = resolveApolloCompanyBankPort();
  if (!port) return null;
  return createBankFirstDrawer({
    port,
    industryName,
    checkDuplicate: (dupInput) => checkCompanyDuplicate(dupInput),
    resolveCap: () => (options.uncapped ? null : resolveMaxDeliveredCandidates()),
    newDrawId: () => randomUUID(),
    // El MISMO paso de número fiscal oficial que Tavily y Claude (SII, RES, …).
    refreshOfficialIdentity: (candidates, context) =>
      buildTavilyOfficialIdentityEnricher({
        country: context.countryName,
        countryCode: context.countryCode,
        sector: industryName,
      })(candidates),
    // El MISMO rescate de Claude que corre después de la búsqueda, con su bandera.
    reviewInline: options.reviewInline === false ? undefined : async ({ batchId, triggeredBy, windowMs }) => {
      if (!isAgent1ClaudeRescueEnabled()) return false;
      const [{ rescueBatchWithClaude }, { buildLiveRescueBatchDeps }] = await Promise.all([
        import('@/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch'),
        import('@/server/agents/prospecting-toolkit/claude-classifier/rescue/rescue-batch.server'),
      ]);
      const summary = await rescueBatchWithClaude(
        { batchId, triggeredBy, deadlineMs: windowMs },
        buildLiveRescueBatchDeps(triggeredBy),
      );
      return summary.ok;
    },
    write: (writeInput) =>
      writeProspectingCandidates({
        pipelineOutput: buildBankPipelineOutput({
          industryName,
          countryCode: writeInput.countryCode,
          countryName: writeInput.countryName,
          requestedTarget: writeInput.requestedTarget,
          candidates: writeInput.candidates,
          provider: writeInput.candidateProvenance === 'apollo' ? 'apollo_organizations' : 'tavily',
          ...(writeInput.subindustries ? { subindustries: writeInput.subindustries } : {}),
        }),
        triggeredByUserId: writeInput.requestedByUserId,
        ownerId: writeInput.requestedByUserId,
        source: 'agent_1',
        dryRun: false,
        existingBatchId: writeInput.batchId,
        targetPersistibleCandidates: writeInput.requestedTarget,
        maxDeliveredCandidates: options.uncapped ? null : resolveMaxDeliveredCandidates(),
        holdBatchStatus: true,
        candidateProvenance: writeInput.candidateProvenance,
        extraBatchMetadata: writeInput.metadata,
      }),
  });
}
