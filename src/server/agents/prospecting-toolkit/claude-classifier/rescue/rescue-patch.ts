/**
 * Agente 1 · Rescate con Claude — qué se escribe en cada fila (puro).
 *
 * Nunca muta la metadata recibida: siempre devuelve objetos nuevos.
 */

import { buildClassificationMetadata } from '../classification-metadata';
import { CLAUDE_CLASSIFIER_CONTRACT_VERSION, type CompanyClassificationResult } from '../types';
import type { RescueDecision } from './rescue-decision';

export const CLAUDE_RESCUE_METADATA_KEY = 'claude_rescue';
export const CLAUDE_EMPLOYEE_COUNT_SOURCE = 'claude_classifier';

/** Condiciones del contrato de completitud que el rescate puede dar por cumplidas. */
const SECTOR_CONDITION = 'subindustry_match';
const SIZE_CONDITION = 'employee_count_status';
const LINKEDIN_CONDITION = 'linkedin_status';

/** Un sitio caído o un error del modelo no es un veredicto: se vuelve a intentar. */
export const RETRYABLE_OUTCOMES: ReadonlySet<string> = new Set(['website_unreachable', 'model_error']);

/**
 * AUDIT-A1-WS7 — los reintentos tienen tope. Antes un sitio siempre caído o un
 * error del modelo repetido volvía a gastar en cada vuelta y en cada botón, sin fin.
 * El contador vive FUERA de `claude_rescue` (que la marca «en proceso» reescribe).
 */
export const RESCUE_RETRY_ATTEMPTS_KEY = 'claude_rescue_retry_attempts';
export const RESCUE_MAX_RETRY_ATTEMPTS = 3;

export function retryAttemptsOf(container: Record<string, unknown> | null | undefined): number {
  const value = container?.[RESCUE_RETRY_ATTEMPTS_KEY];
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
}

/** El contenedor (metadata o evidencia) con un intento reintentable más. */
export function withRetryAttempt<T extends Record<string, unknown>>(container: T): T {
  return { ...container, [RESCUE_RETRY_ATTEMPTS_KEY]: retryAttemptsOf(container) + 1 };
}

/** Una marca «en proceso» más vieja que esto se considera abandonada. */
export const RESCUE_STALE_AFTER_MS = 15 * 60 * 1000;

export function buildRescueInProgress(startedAt: string): Record<string, unknown> {
  return { contract_version: CLAUDE_CLASSIFIER_CONTRACT_VERSION, decision: 'in_progress', started_at: startedAt };
}

/** ¿Hay que (re)procesar esta fila? Sin veredicto, o con uno reintentable, o con una marca vieja. */
/** Decisiones SIN veredicto de sector: se reintentan si cambió el contrato del clasificador. */
const NO_VERDICT_DECISIONS = new Set(['unchanged', 'data_completed']);

/**
 * `classification` = `metadata.claude_classification` de la fila. Con contrato viejo,
 * un «admit» cuyo sector NUNCA se confirmó (antes de existir `data_completed`, Prod
 * 30-09: KFC, mineras, Diario Gestión) tampoco es un veredicto y se reintenta.
 */
export function rescueStillPending(
  rescue: unknown,
  nowMs: number,
  classification?: unknown,
  /** AUDIT-A1-WS7 — intentos reintentables ya hechos (`retryAttemptsOf`). */
  retryAttempts: number = 0,
): boolean {
  if (!rescue || typeof rescue !== 'object') return true;
  const r = rescue as { decision?: unknown; started_at?: unknown; contract_version?: unknown };
  if (r.decision === 'in_progress') {
    const startedAt = typeof r.started_at === 'string' ? Date.parse(r.started_at) : NaN;
    return !(Number.isFinite(startedAt) && nowMs - startedAt < RESCUE_STALE_AFTER_MS);
  }
  if (r.decision === 'retryable') return retryAttempts < RESCUE_MAX_RETRY_ATTEMPTS;
  // Un clasificador nuevo puede dar el veredicto que el anterior no pudo; lo decidido
  // (descartes, admisiones) NUNCA se reabre.
  if (r.contract_version === CLAUDE_CLASSIFIER_CONTRACT_VERSION) return false;
  if (NO_VERDICT_DECISIONS.has(String(r.decision))) return true;
  if (r.decision === 'admit') {
    const sector = (classification as { sector?: { matches_current_industry?: unknown } | null } | undefined)?.sector;
    return sector?.matches_current_industry !== true;
  }
  return false;
}

export type ClaudeRescueMetadata = {
  contract_version: typeof CLAUDE_CLASSIFIER_CONTRACT_VERSION;
  decided_at: string;
  /**
   * `admit` = pasó el filtro de sector; `data_completed` = sólo se completaron datos
   * (tamaño/LinkedIn), el sector NO quedó confirmado. Prod 30-09: «admit» sin sector
   * confirmado se leía como «pasó el filtro».
   */
  decision: RescueDecision['kind'] | 'data_completed';
  /** Claude vio otro sector sin evidencia suficiente para descartar. */
  sector_warning: 'claude_sector_mismatch_unconfirmed' | null;
  /**
   * AUDIT-A1-WS7 — Claude vio un tamaño bajo el umbral con una fuente que no es de
   * esta empresa (o sin confianza suficiente): aviso, nunca descarte.
   */
  size_warning?: 'claude_size_below_min_unconfirmed';
  discard_reason: string | null;
  discard_detail: string | null;
  discard_source_url: string | null;
  /** `reassign`: la macroindustria real (la fila sigue en revisión, sin contar para la meta). */
  reassigned_industry_id?: string;
  reassigned_industry_name?: string;
  reassigned_detail?: string;
  reassigned_source_url?: string;
  resolved_conditions: string[];
};

type Metadata = Record<string, unknown>;

function asObject(value: unknown): Metadata | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Metadata) : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

export function buildRescueMetadata(
  decision: RescueDecision,
  resolved: readonly string[],
  decidedAt: string,
): ClaudeRescueMetadata {
  return {
    contract_version: CLAUDE_CLASSIFIER_CONTRACT_VERSION,
    decided_at: decidedAt,
    decision: decision.kind === 'admit' && !decision.sectorConfirmed ? 'data_completed' : decision.kind,
    sector_warning:
      (decision.kind === 'admit' || decision.kind === 'unchanged') && decision.sectorMismatchUnconfirmed ? 'claude_sector_mismatch_unconfirmed' : null,
    ...((decision.kind === 'admit' || decision.kind === 'unchanged') && decision.sizeBelowMinUnconfirmed
      ? { size_warning: 'claude_size_below_min_unconfirmed' as const }
      : {}),
    discard_reason: decision.kind === 'discard' ? decision.reason : null,
    discard_detail: decision.kind === 'discard' ? decision.detail : null,
    discard_source_url: decision.kind === 'discard' ? decision.sourceUrl : null,
    ...(decision.kind === 'reassign'
      ? {
          reassigned_industry_id: decision.industryId,
          reassigned_industry_name: decision.industryName,
          reassigned_detail: decision.detail,
          reassigned_source_url: decision.sourceUrl,
        }
      : {}),
    resolved_conditions: [...resolved],
  };
}

/** Motivo en `target_completeness` de una fila con la industria corregida. */
export const INDUSTRY_REASSIGNED_CONDITION = 'industry_reassigned_by_claude';

/**
 * Una empresa de OTRA industria nunca cuenta para la meta de esta búsqueda: se
 * declara en `target_completeness` (la misma forma que lee el resto de SellUp).
 */
export function buildReassignedCompleteness(completeness: Metadata | null): Metadata {
  const add = (list: unknown) => [...stringList(list).filter((c) => c !== INDUSTRY_REASSIGNED_CONDITION), INDUSTRY_REASSIGNED_CONDITION];
  return {
    ...(completeness ?? {}),
    failed_conditions: add(completeness?.failed_conditions),
    review_only_reasons: add(completeness?.review_only_reasons),
    complete_valid: false,
    counts_toward_target: false,
    review_only: true,
  };
}

/**
 * Columnas de la industria corregida. La subindustria de la industria anterior se
 * borra (no pertenece a la nueva). `catalog_version_id` lo añade el servidor con
 * `attachIndustryCatalogVersion`: la tabla exige industria + versión juntas.
 */
export function reassignedIndustryColumns(decision: Extract<RescueDecision, { kind: 'reassign' }>): {
  industry: string;
  industry_id: string;
  subindustry: null;
  subindustry_id: null;
} {
  return { industry: decision.industryName, industry_id: decision.industryId, subindustry: null, subindustry_id: null };
}

/**
 * `prospect_candidates` exige `catalog_version_id` cuando hay `industry_id`
 * (`pc_industry_requires_version` + FK compuesta a `industries`). Prod 02-10: sin
 * esto TODAS las reasignaciones fallaban al escribir. Si no se conoce la versión,
 * se quita el `industry_id` y se conserva el nombre: la fila no se pierde.
 */
export function attachIndustryCatalogVersion<T extends Record<string, unknown>>(
  columns: T,
  catalogVersionId: string | null,
): Record<string, unknown> {
  if (typeof columns.industry_id !== 'string') return columns;
  if (catalogVersionId) return { ...columns, catalog_version_id: catalogVersionId };
  const rest: Record<string, unknown> = { ...columns };
  delete rest.industry_id;
  return rest;
}

export function buildReassignReviewNote(decision: Extract<RescueDecision, { kind: 'reassign' }>): string {
  return `Industria corregida por Rumbo (no cuenta para la meta). ${decision.detail}`;
}

/**
 * Quita de `target_completeness` lo que Claude resolvió y recalcula si el
 * candidato ya cuenta para la meta. Si quedan otras condiciones (LinkedIn,
 * duplicado, calidad), sigue sin contar: el rescate sólo resuelve lo suyo.
 */
export function resolveCompletenessConditions(
  completeness: Metadata | null,
  decision: Extract<RescueDecision, { kind: 'admit' }>,
): { completeness: Metadata | null; resolved: string[] } {
  if (!completeness) return { completeness: null, resolved: [] };
  const failed = stringList(completeness.failed_conditions);
  const requestedSubindustries = stringList(completeness.requested_subindustries);
  const resolvable = new Set<string>();
  // Con subindustrias pedidas, la macroindustria no basta (el catálogo v2 no tiene subindustrias).
  if (decision.sectorConfirmed && requestedSubindustries.length === 0) resolvable.add(SECTOR_CONDITION);
  if (decision.sizeConfirmed) resolvable.add(SIZE_CONDITION);
  if (decision.linkedinConfirmed) resolvable.add(LINKEDIN_CONDITION);

  const resolved = failed.filter((c) => resolvable.has(c));
  if (resolved.length === 0) return { completeness, resolved };
  const keep = (list: unknown) => stringList(list).filter((c) => !resolvable.has(c));
  const remaining = keep(completeness.failed_conditions);
  const complete = remaining.length === 0;
  return {
    resolved,
    completeness: {
      ...completeness,
      failed_conditions: remaining,
      blocking_reasons: keep(completeness.blocking_reasons),
      review_only_reasons: keep(completeness.review_only_reasons),
      complete_valid: complete,
      counts_toward_target: complete,
      review_only: !complete,
      resolved_by_claude: resolved,
    },
  };
}

/** `icp_size_gate` cuando Claude demuestra que la empresa está bajo el umbral. */
export function buildIcpSizeGateBelow(
  previous: Metadata | null,
  range: { min: number; max: number | null; quote: string },
  minEmployees: number,
): Metadata {
  return {
    ...(previous ?? {}),
    decision: 'block',
    size_status: 'estimated_below_threshold',
    threshold: minEmployees,
    normalized_min_employees: range.min,
    normalized_max_employees: range.max ?? range.min,
    requires_human_review: false,
    reason: `Claude: «${range.quote.slice(0, 120)}»`,
    source: CLAUDE_EMPLOYEE_COUNT_SOURCE,
  };
}

/** Patch de una fila ya clasificada que lo guardado demuestra bajo el umbral (sin llamar a Claude). */
export function buildStoredSmallSizeDiscardPatch(
  metadata: Metadata | null,
  decision: Extract<RescueDecision, { kind: 'discard' }>,
  minEmployees: number,
  decidedAt: string,
): CandidateRescuePatch {
  const range = (asObject(metadata?.claude_classification)?.employee_range ?? null) as
    | { min?: number; max?: number | null; quote?: string }
    | null;
  return {
    status: 'discarded',
    review_notes: `Descartada automáticamente (Claude): ${decision.detail}`,
    metadata: {
      ...(metadata ?? {}),
      ...(range && typeof range.quote === 'string'
        ? {
            icp_size_gate: buildIcpSizeGateBelow(
              asObject(metadata?.icp_size_gate),
              { min: range.min ?? 0, max: range.max ?? null, quote: range.quote },
              minEmployees,
            ),
          }
        : {}),
      [CLAUDE_RESCUE_METADATA_KEY]: { ...buildRescueMetadata(decision, [], decidedAt), from_stored_classification: true },
    },
  };
}

export function buildIcpSizeGatePass(
  previous: Metadata | null,
  result: CompanyClassificationResult,
  minEmployees: number,
): Metadata | null {
  const range = result.employeeRange;
  if (!range) return previous;
  return {
    ...(previous ?? {}),
    decision: 'pass',
    size_status: 'estimated_above_threshold',
    threshold: minEmployees,
    normalized_min_employees: range.min,
    normalized_max_employees: range.max ?? range.min,
    requires_human_review: false,
    reason: `Claude: «${range.quote.slice(0, 120)}»`,
    source: CLAUDE_EMPLOYEE_COUNT_SOURCE,
  };
}

/**
 * `metadata.linkedin_enrichment` en la forma canónica de SellUp (la que lee
 * `getCandidateLinkedInUrl`). Nunca pisa un LinkedIn ya encontrado.
 */
export function buildLinkedInEnrichmentFromClaude(
  previous: Metadata | null,
  result: CompanyClassificationResult,
  checkedAt: string,
): Metadata | null {
  if (!result.linkedin) return previous;
  if (previous?.status === 'found' && typeof previous.company_url === 'string') return previous;
  return {
    enabled: true,
    status: 'found',
    company_url: result.linkedin.url,
    normalized_company_slug: result.linkedin.slug,
    confidence: result.linkedin.source === 'website_social_link' ? 90 : 75,
    match_reason: `claude_classifier:${result.linkedin.source}`,
    signals: null,
    warnings: [],
    source: result.linkedin.source,
    checked_at: checkedAt,
  };
}

/**
 * FEEDBACK 14-12 (Diego · Chile) — Claude vio el rango de empleados con cita, pero sólo se
 * guardaba si alcanzaba el mínimo de la búsqueda: con otra fuente que ya dejó pasar la
 * empresa (51-200 frente a 100), el vendedor veía «Tamaño» vacío. Ahora el rango se muestra
 * como TEXTO (`company_size`) cuando la fila no tiene ningún tamaño. No toca el número ni
 * el estado de tamaño: ningún filtro ni descarte cambia.
 */
export function buildClaudeSizeLabel(range: CompanyClassificationResult['employeeRange'] | null | undefined): string | null {
  if (!range || !Number.isFinite(range.min) || range.min <= 0) return null;
  const fmt = (n: number) => n.toLocaleString('es-CO');
  const span = range.max != null && range.max > range.min ? `${fmt(range.min)}-${fmt(range.max)}` : `${fmt(range.min)}+`;
  return `${span} empleados (según la web, Claude)`;
}

export function withClaudeSizeLabel<T extends { employee_count?: number; metadata: Metadata }>(
  patch: T,
  row: { employee_count?: number | null; company_size?: string | null },
  range: CompanyClassificationResult['employeeRange'] | null | undefined,
): T & { company_size?: string } {
  const hasSize =
    (typeof row.employee_count === 'number' && row.employee_count > 0) ||
    (typeof row.company_size === 'string' && row.company_size.trim() !== '') ||
    typeof patch.employee_count === 'number';
  const label = hasSize ? null : buildClaudeSizeLabel(range);
  return label ? { ...patch, company_size: label } : patch;
}

export type CandidateRescuePatch = {
  status?: 'discarded' | 'needs_review';
  review_notes?: string;
  industry?: string;
  industry_id?: string;
  subindustry?: null;
  subindustry_id?: null;
  catalog_version_id?: string;
  employee_count?: number;
  employee_count_status?: 'estimated_100_plus';
  employee_count_source?: string;
  employee_count_confidence?: number;
  company_size?: string;
  /** Dueña 14-12 — web encontrada por Claude para una candidata en revisión que no tenía. */
  website?: string;
  domain?: string;
  metadata: Metadata;
};

/** Cambio para un candidato YA existente («Candidatos por revisar»). */
export function buildCandidateRescuePatch(params: {
  metadata: Metadata | null;
  result: CompanyClassificationResult;
  decision: RescueDecision;
  minEmployees: number;
  decidedAt: string;
}): CandidateRescuePatch {
  const { result, decision, minEmployees, decidedAt } = params;
  const base: Metadata = {
    ...(params.metadata ?? {}),
    claude_classification: buildClassificationMetadata(result, decidedAt),
  };

  if (decision.kind === 'discard') {
    const range = decision.reason === 'claude_size_below_min' ? result.employeeRange : null;
    return {
      status: 'discarded',
      review_notes: `Descartada automáticamente (Claude): ${decision.detail}`,
      metadata: {
        ...base,
        ...(range
          ? { icp_size_gate: buildIcpSizeGateBelow(asObject(base.icp_size_gate), range, minEmployees) }
          : {}),
        [CLAUDE_RESCUE_METADATA_KEY]: buildRescueMetadata(decision, [], decidedAt),
      },
    };
  }
  if (decision.kind === 'reassign') return buildReassignPatch(base, result, decision, minEmployees, decidedAt);
  if (decision.kind === 'unchanged') {
    const retryable = RETRYABLE_OUTCOMES.has(result.outcome);
    const rescue = retryable
      ? { ...buildRescueMetadata(decision, [], decidedAt), decision: 'retryable' }
      : buildRescueMetadata(decision, [], decidedAt);
    const metadata = { ...base, [CLAUDE_RESCUE_METADATA_KEY]: rescue };
    return { metadata: retryable ? withRetryAttempt(metadata) : metadata };
  }

  const { completeness, resolved } = resolveCompletenessConditions(asObject(base.target_completeness), decision);
  const withCompleteness: Metadata = completeness ? { ...base, target_completeness: completeness } : base;
  const metadata: Metadata = {
    ...withCompleteness,
    ...(decision.sizeConfirmed
      ? { icp_size_gate: buildIcpSizeGatePass(asObject(base.icp_size_gate), result, minEmployees) }
      : {}),
    ...(decision.linkedinConfirmed
      ? { linkedin_enrichment: buildLinkedInEnrichmentFromClaude(asObject(base.linkedin_enrichment), result, decidedAt) }
      : {}),
    [CLAUDE_RESCUE_METADATA_KEY]: buildRescueMetadata(decision, resolved, decidedAt),
  };
  const range = decision.sizeConfirmed ? result.employeeRange : null;
  return {
    metadata,
    ...(range
      ? {
          employee_count: range.min,
          employee_count_status: 'estimated_100_plus' as const,
          employee_count_source: CLAUDE_EMPLOYEE_COUNT_SOURCE,
          employee_count_confidence: Math.round(range.confidence * 100),
        }
      : {}),
  };
}

function sizeColumns(range: CompanyClassificationResult['employeeRange'] | null) {
  return range
    ? {
        employee_count: range.min,
        employee_count_status: 'estimated_100_plus' as const,
        employee_count_source: CLAUDE_EMPLOYEE_COUNT_SOURCE,
        employee_count_confidence: Math.round(range.confidence * 100),
      }
    : {};
}

/** Sigue en revisión con la industria real; nunca cuenta para la meta. */
function buildReassignPatch(
  base: Metadata,
  result: CompanyClassificationResult,
  decision: Extract<RescueDecision, { kind: 'reassign' }>,
  minEmployees: number,
  decidedAt: string,
): CandidateRescuePatch {
  const metadata: Metadata = {
    ...base,
    target_completeness: buildReassignedCompleteness(asObject(base.target_completeness)),
    ...(decision.sizeConfirmed
      ? { icp_size_gate: buildIcpSizeGatePass(asObject(base.icp_size_gate), result, minEmployees) }
      : {}),
    ...(decision.linkedinConfirmed
      ? { linkedin_enrichment: buildLinkedInEnrichmentFromClaude(asObject(base.linkedin_enrichment), result, decidedAt) }
      : {}),
    [CLAUDE_RESCUE_METADATA_KEY]: buildRescueMetadata(decision, [], decidedAt),
  };
  return {
    review_notes: buildReassignReviewNote(decision),
    ...reassignedIndustryColumns(decision),
    ...sizeColumns(decision.sizeConfirmed ? result.employeeRange : null),
    metadata,
  };
}
