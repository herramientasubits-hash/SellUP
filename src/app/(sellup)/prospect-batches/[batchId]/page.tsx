import { formatInAppZone } from '@/lib/format-date';
import { MetricStrip } from "@/components/shared/metric-strip";
import { notFound } from 'next/navigation';
import { EMPRESAS_SEARCHES_ROUTE } from '@/config/navigation';
import { bulkSearchHref, searchDisplayName, searchFormLabel } from '@/modules/prospect-batches/searches/search-rows';
import { findBulkSearchRoundForBatch } from '@/modules/prospect-batches/bulk-search/bulk-search-service.server';
import Link from 'next/link';
import {
  Building2,
  CheckCircle2,
  XCircle,
  GitMerge,
  ArrowRightCircle,
  AlertTriangle,
  Layers,
  ChevronDown,
} from "@/icons";
import { PageHeader } from '@/components/shared/page-header';
import { Breadcrumbs } from '@/components/navigation/breadcrumbs';
import { SurfaceCard } from '@/components/shared/surface-card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { CandidatesTableClient } from '@/components/prospect-batches/candidates-table-client';
import { CorporateTreeBatchSections } from '@/components/prospect-batches/corporate-tree/corporate-tree-batch-sections';
import { CompetitorSmallCompaniesSection } from '@/components/prospect-batches/competitor-search/competitor-small-companies-section';
import { CompetitorJudgeNotice } from '@/components/prospect-batches/competitor-search/competitor-judge-notice';
import { CompetitorWithoutWebsiteSection } from '@/components/prospect-batches/competitor-search/competitor-without-website-section';
import { CompetitorMapSection } from '@/components/prospect-batches/competitor-search/competitor-map-section';
import { CompetitorFollowButton } from '@/components/prospect-batches/competitor-search/competitor-follow-button';
import { isFollowingCompetitorReference } from '@/server/prospect-batches/competitor-search/competitor-watch.server';
import { Suspense } from 'react';
import {
  loadCorporateTreeBatchRelationships,
  loadConvertedAccountHubSpotIds,
  loadCorporateTreeParent,
} from '@/modules/prospect-batches/corporate-tree/corporate-tree-relationships.server';
import { StalledRunBanner } from '@/components/prospect-batches/stalled-run-banner';
import { readLatestContinuationJob } from '@/modules/prospect-batches/apollo-continuation-read.server';
import { batchRunAttention } from '@/modules/prospect-batches/stuck-runs/stuck-runs-policy';
import { RollbackBatchDialog } from '@/components/prospect-batches/rollback-batch-dialog';
import { RehydrateBatchButton } from '@/components/prospect-batches/rehydrate-batch-button';
import { ClaudeClassifyBatchButton } from '@/components/prospect-batches/claude-classify-batch-button';
import { isAgent1ClaudeClassifierEnabled, isAgent1ClaudeRescueEnabled } from '@/lib/feature-flags.server';
import { countClaudeClassificationEligible } from '@/server/agents/prospecting-toolkit/claude-classifier/classification-metadata';
import {
  getProspectBatchById,
  getCandidatesByBatch,
  requireActiveUser,
} from '@/modules/prospect-batches/actions';
import { isCurrentUserAdmin } from '@/modules/access/actions';
import { checkCapability } from '@/modules/access/capabilities.server';
import { BatchBulkEnrichmentButton } from '@/components/contact-enrichment/batch-bulk-enrichment-button';
import {
  BATCH_STATUS_LABELS,
  BATCH_SOURCE_LABELS,
  BATCH_SEARCH_DEPTH_LABELS,
  isUsefulReviewCandidate,
} from '@/modules/prospect-batches/types';
import { resolveBatchCandidatesPanelState } from '@/components/prospect-batches/batch-candidates-panel-state';
import type { BatchStatus, BatchSource } from '@/modules/prospect-batches/types';
import {
  OTHER_INDUSTRY_LABEL,
  describeIndustrySplit,
  isIndustryReassigned,
} from '@/modules/prospect-batches/industry-reassigned';
import { getIcpSizeGateSummaryUiState } from '@/components/prospect-batches/icp-size-gate-ui';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SearchAssignButton } from '@/components/searches/search-assign-button';
import { createClient as createSessionClient } from '@/lib/supabase/server';
import { getActiveUsers } from '@/modules/accounts/actions';
import { hasCandidateAssignmentColumn } from '@/modules/assignment/assignment.server';
import { isBatchInScope } from '@/modules/prospect-discards/batch-in-scope.server';
import { competitorSearchTitle, readCompetitorReference } from '@/modules/prospect-batches/competitor-search/competitor-reference';

const BATCH_SOURCE_VENDOR_LABELS: Partial<Record<BatchSource, string>> = {
  socrata_colombia: 'Fuente oficial',
  datos_gob_cl: 'Fuente oficial Chile',
};

const STATUS_VARIANT: Record<
  BatchStatus,
  'neutral' | 'brand' | 'warning' | 'info' | 'positive' | 'negative'
> = {
  draft: 'neutral',
  generating: 'warning',
  ready_for_review: 'brand',
  in_review: 'info',
  completed: 'positive',
  cancelled: 'neutral',
  failed: 'negative',
};

interface Props {
  params: Promise<{ batchId: string }>;
}

// La acción «Sugerir sector y tamaño» (Claude) corre en esta ruta: necesita más
// que el tiempo por defecto. Su propio tope de tiempo la mantiene por debajo.
export const maxDuration = 300;

export default async function BatchDetailPage({ params }: Props) {
  const { batchId } = await params;

  const [batch, candidates, isAdmin, latestContinuation, viewer, bulkEnrich, canAssignSearch, bulkRound] = await Promise.all([
    getProspectBatchById(batchId),
    getCandidatesByBatch(batchId),
    isCurrentUserAdmin(),
    readLatestContinuationJob(batchId),
    requireActiveUser(),
    checkCapability('enriquecerMasivo'),
    // «Asignar a…» la búsqueda entera: quien la lanzó o es responsable (él o su equipo),
    // con la columna de asignación en la base.
    Promise.all([
      isBatchInScope(batchId).catch(() => false),
      createSessionClient()
        .then((supabase) => hasCandidateAssignmentColumn(supabase))
        .catch(() => false),
    ]).then(([inScope, column]) => inScope && column),
    // Dueña 17-11: una ronda de una masiva lleva a la búsqueda completa.
    findBulkSearchRoundForBatch(batchId).catch(() => null),
  ]);
  const assignableUsers = canAssignSearch ? await getActiveUsers().catch(() => []) : [];

  if (!batch) notFound();

  // AGENT1-STUCK-RUNS-CLOSE-1 — ¿quedó la corrida a medias? (botones Continuar / Terminar)
  const runAttention = batchRunAttention({
    status: batch.status,
    updatedAt: batch.updated_at ?? null,
    nowMs: new Date().getTime(),
    hasOpenContinuation: latestContinuation?.status === 'pending' || latestContinuation?.status === 'processing',
    source: batch.source ?? null,
  });
  // AUDIT-HARDENING-1 — sólo quien creó la corrida puede continuarla o terminarla
  // (el servidor responde 403 a cualquier otro): a los demás no se les ofrece.
  const isRunOwner = batch.created_by !== null && batch.created_by === viewer.internalUserId;

  const claudeEligibleCount = isAgent1ClaudeClassifierEnabled()
    ? countClaudeClassificationEligible(candidates)
    : 0;

  const isStructuredRues =
    batch.country_code === 'CO' ||
    (batch.source as string) === 'socrata_colombia' ||
    batch.metadata?.source_provider === 'socrata_colombia' ||
    batch.metadata?.source_key === 'co_rues' ||
    (batch.metadata?.batch_type === 'structured' &&
      (batch.metadata?.source_key === 'co_rues' ||
        batch.metadata?.source_provider === 'socrata_colombia' ||
        (batch.source as string) === 'socrata_colombia'));

  const isStructuredChile =
    batch.country_code === 'CL' ||
    batch.source === 'datos_gob_cl' ||
    batch.metadata?.source_key === 'datos_gob_cl' ||
    batch.metadata?.source_key === 'cl_res' ||
    batch.metadata?.source_provider === 'datos_gob_cl' ||
    (batch.metadata?.batch_type === 'structured' &&
      (batch.metadata?.source_key === 'datos_gob_cl' ||
        batch.metadata?.source_key === 'cl_res' ||
        batch.metadata?.source_provider === 'datos_gob_cl'));

  const isStructuredOfficial = isStructuredRues || isStructuredChile;
  // AGENT1-CORPORATE-TREE-2 — el lote del árbol es del Agente 1 pero de varios
  // países: se titula con su nombre («Árbol · Cencosud»), no con país · industria.
  const isCorporateTreeBatch = batch.metadata?.search_mode === 'corporate_tree';
  const isApolloCandidateBatch = !isStructuredOfficial && batch.source === 'agent_1' && !isCorporateTreeBatch;
  // AGENT1-SUPPLIER-SEARCH-3 — «Proveedores de una empresa»: el título dice de quién. Se lee
  // del bloque `supplier_search` (no de `search_mode`, que el escritor pisaba en los lotes
  // anteriores a #699).
  const supplierReference =
    (batch.metadata?.supplier_search as { reference_company_name?: unknown } | undefined)?.reference_company_name ?? null;
  const corporateTreeRelationships = isCorporateTreeBatch ? await loadCorporateTreeBatchRelationships(batch.id) : [];
  // FASE C — si este árbol se buscó desde una empresa de otro árbol, el enlace a ese árbol.
  const corporateTreeParent = isCorporateTreeBatch ? await loadCorporateTreeParent(corporateTreeRelationships) : null;
  // «Ver en HubSpot» en el árbol (Bryan 09-12): el ID de HubSpot de las que ya son cuenta.
  const corporateTreeAccountHubSpotIds = isCorporateTreeBatch
    ? await loadConvertedAccountHubSpotIds(candidates)
    : new Map<string, string>();

  // «Competidores de una empresa»: el título dice de quién («Competidores de Alpina · Colombia»).
  const competitorReference = readCompetitorReference(batch.metadata);
  const pageTitle =
    typeof supplierReference === 'string' && supplierReference.trim()
      ? [`Proveedores de ${supplierReference}`, batch.country, batch.industry].filter(Boolean).join(' · ')
      : competitorReference
      ? `${competitorSearchTitle(competitorReference.name)}${batch.country ? ` · ${batch.country}` : ''}`
      : // Dueña 28-10: el mismo nombre que en Empresas › Búsquedas («forma · país · industria»).
        searchDisplayName({
          formLabel: searchFormLabel(batch.source, batch.metadata as Record<string, unknown> | null),
          country: batch.country,
          industry: isStructuredChile ? null : batch.industry,
          name: batch.name,
        });

  const chileSubtitle = isStructuredChile
    ? `Fuente oficial Chile · RES · ${formatInAppZone(batch.created_at, { day: '2-digit', month: 'short', year: 'numeric' }, 'es-CL')}`
    : null;

  const pageSubtitle = typeof supplierReference === 'string' && supplierReference.trim()
    ? `Empresas con evidencia pública de que le venden a ${supplierReference}. Revisa en cada una la página que lo prueba.`
    : (isStructuredOfficial || isApolloCandidateBatch)
    ? (chileSubtitle ?? batch.name)
    : (batch.description ?? undefined);

  // AGENT1-CUT4-C — `isUsefulReviewCandidate` YA NO es la puerta de VISIBILIDAD.
  // `getCandidatesByBatch` devuelve el universo durable del lote (contrato de
  // CUT-1, el mismo del que salen los conteos), y ese universo entero se monta.
  // Un candidato CO sin NIT —el disparador de CUT-4— se ve como cualquier otro.
  //
  // El clasificador conserva intacta su semántica y sigue siendo útil AQUÍ para
  // lo único que le corresponde: ANOTAR por qué una fila está señalada por
  // calidad. Anotar no es ocultar, y la tabla no lo consulta.
  const qualityFlaggedCandidates = candidates.filter((c) => !isUsefulReviewCandidate(c));
  // La IA les corrigió la industria: siguen para revisar, pero no cuentan para la meta.
  const otherIndustryCandidates = candidates.filter((c) => isIndustryReassigned(c.metadata));
  const industrySplit = describeIndustrySplit({
    total: candidates.length,
    reassigned: otherIndustryCandidates.length,
    requestedIndustry: batch.industry,
  });

  const counts = {
    total: batch.total_candidates ?? 0,
    needs_review: batch.needs_review_count ?? 0,
    approved: batch.approved_count ?? 0,
    discarded: batch.discarded_count ?? 0,
    converted: batch.converted_count ?? 0,
    duplicates: batch.duplicate_count ?? 0,
  };

  // Lo LISTADO es ahora el universo durable recuperado, no un subconjunto de
  // calidad. Si `listedCount` quedara por debajo del total, sería por lectura
  // paginada, jamás por el clasificador — y el aviso lo dice sin negar filas.
  const candidatesPanel = resolveBatchCandidatesPanelState({
    batchId: batch.id,
    durableTotal: counts.total,
    listedCount: candidates.length,
  });

  const summaryCards = [
    {
      label: 'Total emp. candidatas',
      value: counts.total,
      icon: Building2,
      color: 'text-foreground',
      bg: 'bg-surface-muted',
    },
    {
      label: 'Necesitan revisión',
      value: counts.needs_review,
      icon: AlertTriangle,
      color: 'text-warning',
      bg: 'bg-warning/15',
    },
    {
      label: 'Aprobados',
      value: counts.approved,
      icon: CheckCircle2,
      color: 'text-success',
      bg: 'bg-success/10',
    },
    {
      label: 'Descartados',
      value: counts.discarded,
      icon: XCircle,
      color: 'text-muted-foreground',
      bg: 'bg-surface-muted',
    },
    {
      label: 'Convertidos',
      value: counts.converted,
      icon: ArrowRightCircle,
      color: 'text-primary',
      bg: 'bg-primary/10',
    },
    {
      label: 'Posibles duplicados',
      value: counts.duplicates,
      icon: GitMerge,
      color: 'text-warning',
      bg: 'bg-warning/15',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <PageHeader
        breadcrumbs={
          <Breadcrumbs items={[{ label: 'Empresas', href: '/accounts' }, { label: 'Búsquedas', href: EMPRESAS_SEARCHES_ROUTE }, pageTitle]} />
        }
        backHref={EMPRESAS_SEARCHES_ROUTE}
        title={pageTitle}
        description={pageSubtitle}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {/* Las empresas que esta búsqueda ya creó, directo a la búsqueda masiva de contactos. */}
            {bulkEnrich.ok && counts.converted > 0 && (
              <BatchBulkEnrichmentButton batchId={batch.id} convertedCount={counts.converted} />
            )}
            {assignableUsers.length > 0 && counts.needs_review > 0 && (
              <SearchAssignButton searchId={batch.id} searchName={batch.name} users={assignableUsers} />
            )}
            {isAdmin &&
              batch.metadata?.batch_type === 'structured' &&
              (batch.metadata?.source_key === 'co_rues' ||
                batch.metadata?.source_provider === 'socrata_colombia' ||
                batch.source === 'socrata_colombia' ||
                batch.source === 'datos_gob_cl' ||
                batch.metadata?.source_key === 'datos_gob_cl' ||
                batch.metadata?.source_key === 'cl_res') && (
                <RehydrateBatchButton batchId={batch.id} />
              )}
            {/* Dueña 06-10: sin «Completar con Claude», «Buscar más con Claude» ni
                «Agregar empresa candidata» en el lote. El rescate con Claude corre
                solo al terminar la búsqueda y se relanza mientras quede trabajo. */}
            {isAdmin && !isAgent1ClaudeRescueEnabled() && claudeEligibleCount > 0 && (
              <ClaudeClassifyBatchButton batchId={batch.id} eligibleCount={claudeEligibleCount} />
            )}
            {/* Deshacer una búsqueda entera es una operación de administración. */}
            {isAdmin &&
              batch.metadata?.batch_type === 'structured' &&
              batch.metadata?.initiated_by === 'agent_1' &&
              batch.metadata?.source_key === 'co_rues' &&
              ['ready_for_review', 'preview', 'draft', 'in_review'].includes(batch.status) &&
              batch.converted_count === 0 && (
                <RollbackBatchDialog batchId={batch.id} batchName={batch.name} />
              )}
          </div>
        }
      />

      {bulkRound && (
        <Alert variant="info">
          <AlertTitle className="text-sm text-foreground">
            Esta es la ronda {bulkRound.round} de una búsqueda masiva
          </AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-x-2 text-xs">
            Las cifras de aquí son sólo de esta ronda.
            <Link href={bulkSearchHref(bulkRound.bulkSearchId)} className="font-medium text-primary underline-offset-4 hover:underline">
              Ver la búsqueda completa
            </Link>
          </AlertDescription>
        </Alert>
      )}

      {runAttention !== 'none' && isRunOwner && <StalledRunBanner batchId={batch.id} attention={runAttention} />}

      {/* Banner importación externa */}
      {(batch.source as string) === 'external_import' && (() => {
        const hasImportValidation = !!(batch.metadata?.import_validation);
        const hsNotConfigured = candidates.some(
          (c) =>
            ((c.metadata?.validation as Record<string, unknown> | undefined)
              ?.hubspot_duplicate_check as Record<string, unknown> | undefined)
              ?.status === 'not_configured',
        );
        return (
          <Alert className="animate-su-fade-in motion-reduce:animate-none">
            {hasImportValidation ? (
              <>
                <AlertTitle className="flex flex-wrap items-center gap-2 text-sm">
                  Candidatos importados y validados automáticamente
                  {hsNotConfigured && <Badge variant="neutral">HubSpot no configurado</Badge>}
                </AlertTitle>
                <AlertDescription className="text-xs">
                  SellUp revisó duplicidad local y calidad básica. HubSpot se validará cuando la
                  integración esté configurada.
                </AlertDescription>
              </>
            ) : (
              <>
                <AlertTitle className="text-sm">Candidatos importados desde fuente externa</AlertTitle>
                <AlertDescription className="text-xs">
                  Estos candidatos fueron cargados manualmente o desde un archivo externo.
                  Requieren revisión humana antes de aprobarse o sincronizarse.
                </AlertDescription>
              </>
            )}
          </Alert>
        );
      })()}

      {/* Alerta de rollback lógico aplicado */}
      {batch.status === 'cancelled' && batch.metadata?.rollback_logical === true && (
        <Alert variant="destructive" className="animate-su-fade-in motion-reduce:animate-none">
          <AlertTitle className="text-sm">Lote revertido</AlertTitle>
          <AlertDescription className="text-xs">
            Los datos permanecen para auditoría, pero el lote ya no está operativo.
            {typeof batch.metadata?.rollback_reason === 'string' && (
              <span className="mt-1 block font-mono">Motivo: {batch.metadata.rollback_reason}</span>
            )}
          </AlertDescription>
        </Alert>
      )}

      {/* Banner revisión humana — lotes estructurados */}
      {batch.metadata?.batch_type === 'structured' &&
        batch.metadata?.human_review_required === true && (
          <Alert variant="info" className="animate-su-fade-in motion-reduce:animate-none">
            <AlertTitle className="text-sm text-foreground">Empresas verificadas con fuente oficial</AlertTitle>
            <AlertDescription className="text-xs">
              {isStructuredChile
                ? 'Estas empresas fueron contrastadas con el Registro de Empresas y Sociedades de Chile. Requieren revisión humana antes de aprobarse o sincronizarse.'
                : 'Estas empresas fueron contrastadas con el registro oficial de Colombia. Requieren revisión humana antes de aprobarse o sincronizarse con HubSpot.'}
            </AlertDescription>
          </Alert>
        )}

      {/* Alerta modo mock */}
      {batch.metadata?.generation_mode === 'mock' && (
        <Alert variant="warning">
          <AlertTitle className="text-sm">Lote generado en modo prueba</AlertTitle>
          <AlertDescription className="text-xs">
            Este lote fue generado con datos mock para validar el flujo del pipeline. No usar estos candidatos para convertirlos en empresas reales.
          </AlertDescription>
        </Alert>
      )}

      {/* Alerta novelty: empresas omitidas por repetición reciente */}
      {(() => {
        const ns = batch.metadata?.novelty_summary as
          | { skipped_count?: number; skipped_items?: { name: string }[] }
          | undefined;
        const skippedCount = ns?.skipped_count ?? 0;
        if (skippedCount === 0) return null;
        const previewNames = (ns?.skipped_items ?? [])
          .slice(0, 3)
          .map((i) => i.name);
        return (
          <Alert variant="warning">
            <AlertTitle className="text-sm">
              SellUp omitió {skippedCount} empresa{skippedCount !== 1 ? 's' : ''} repetida{skippedCount !== 1 ? 's' : ''}
            </AlertTitle>
            <AlertDescription className="text-xs">
              {skippedCount === 1
                ? 'Esta empresa ya estaba pendiente de revisión en un lote reciente y fue omitida para evitar duplicados.'
                : `Estas empresas ya estaban pendientes de revisión en lotes recientes y fueron omitidas para evitar duplicados.`}
              {previewNames.length > 0 && (
                <span className="ml-1">
                  Ej.: {previewNames.join(', ')}{(ns?.skipped_items?.length ?? 0) > 3 ? '…' : '.'}
                </span>
              )}
            </AlertDescription>
          </Alert>
        );
      })()}

      {/* Alerta modo prueba controlada con búsqueda real */}
      {batch.metadata?.generation_mode === 'controlled_real_test' && (
        <Alert variant="info">
          <AlertTitle className="text-sm">Lote generado con búsqueda web real (prueba controlada)</AlertTitle>
          <AlertDescription className="text-xs">
            Este lote fue generado usando Tavily para búsquedas reales en modo de prueba controlada. Los datos son reales pero el lote se generó en un entorno de validación — revisar antes de convertir candidatos.
          </AlertDescription>
        </Alert>
      )}

      {/* Información de búsqueda incremental */}
      {(() => {
        const topMeta = batch.metadata as Record<string, unknown> | undefined;
        // Grouped structure (16T.2+); fallback to top-level for batches generated before grouping.
        const meta = (topMeta?.incremental_search as Record<string, unknown> | undefined) ?? (
          topMeta?.rounds_executed !== undefined ? topMeta : undefined
        );
        const roundsExecuted = meta?.rounds_executed as number | undefined;
        if (!roundsExecuted) return null;
        const stoppedReason = meta?.stopped_reason as string | undefined;
        const totalRaw = meta?.total_raw_evaluated as number | undefined;
        const totalAcc = meta?.total_candidates_accumulated as number | undefined;
        const usefulCount = meta?.useful_candidates_count as number | undefined;
        const reasonLabels: Record<string, string> = {
          min_useful_reached: 'Mínimo útiles alcanzado',
          max_rounds_reached: 'Rondas máximas alcanzadas',
          max_raw_exceeded: 'Límite de resultados alcanzado',
          no_results_round_1: 'Sin resultados en ronda 1',
          cost_limit_exceeded: 'Límite de costo alcanzado',
          error: 'Error en búsqueda',
        };
        return (
          <Alert variant="info">
            <AlertTitle className="text-sm text-foreground">
              Búsqueda incremental · {roundsExecuted} ronda{roundsExecuted !== 1 ? 's' : ''}
            </AlertTitle>
            <AlertDescription className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
              {stoppedReason && (
                <span>Detuvo por: <span className="font-medium text-foreground">{reasonLabels[stoppedReason] ?? stoppedReason}</span></span>
              )}
              {totalRaw !== undefined && (
                <span>Resultados evaluados: <span className="font-medium text-foreground">{totalRaw}</span></span>
              )}
              {totalAcc !== undefined && (
                <span>Candidatos acumulados: <span className="font-medium text-foreground">{totalAcc}</span></span>
              )}
              {usefulCount !== undefined && (
                <span>Útiles: <span className="font-medium text-foreground">{usefulCount}</span></span>
              )}
            </AlertDescription>
          </Alert>
        );
      })()}

      {/* Batch meta */}
      <div className="flex flex-wrap items-center gap-2">
        {batch.metadata?.review_ready === false && batch.status === 'ready_for_review' ? (
          <Badge variant="neutral">
            Sin candidatas útiles
          </Badge>
        ) : (
          <Badge variant={STATUS_VARIANT[batch.status]}>
            {BATCH_STATUS_LABELS[batch.status]}
          </Badge>
        )}
        <Badge variant="outline">
          {isApolloCandidateBatch
            ? 'Fuente comercial'
            : isStructuredChile
            ? 'Fuente oficial Chile'
            : (BATCH_SOURCE_VENDOR_LABELS[batch.source] ?? BATCH_SOURCE_LABELS[batch.source])}
        </Badge>
        {!isStructuredOfficial && !isApolloCandidateBatch && (
          <Badge variant="outline">
            Profundidad: {BATCH_SEARCH_DEPTH_LABELS[batch.search_depth]}
          </Badge>
        )}
        {batch.country && (
          <Badge variant="outline">
            {batch.country}
          </Badge>
        )}
        {batch.industry && (
          <Badge variant="outline">
            {isStructuredChile ? `Criterio solicitado: ${batch.industry}` : batch.industry}
          </Badge>
        )}
        {!isApolloCandidateBatch && batch.estimated_cost_usd !== null && batch.estimated_cost_usd > 0 && (
          <Badge variant="outline">
            Costo est.: ${Number(batch.estimated_cost_usd).toFixed(4)}
          </Badge>
        )}
      </div>

      {/* Summary cards */}
      <MetricStrip
        aria-label="Resumen de la búsqueda"
        items={summaryCards.map((card) => ({ label: card.label, value: card.value }))}
      />

      {/* ICP Size Gate summary */}
      {(() => {
        const icpSummary = getIcpSizeGateSummaryUiState(
          batch.metadata as Record<string, unknown> | null | undefined
        );
        if (!icpSummary.hasSummary) return null;
        return (
          <SurfaceCard>
            <div className="flex items-center justify-between gap-2 mb-3">
              <p className="text-xs font-semibold text-muted-foreground">
                Tamaño ICP
              </p>
              <span className="text-xs text-muted-foreground">
                Umbral: {icpSummary.threshold}
              </span>
            </div>
            <div className="flex flex-wrap gap-4">
              <div className="space-y-0.5">
                <p className="text-xs text-muted-foreground">ICP &gt;200</p>
                <p className="text-xl font-semibold tabular-nums text-success">
                  {icpSummary.pass}
                </p>
              </div>
              <div className="space-y-0.5">
                <p className="text-xs text-muted-foreground">Pendiente</p>
                <p className="text-xl font-semibold tabular-nums text-warning">
                  {icpSummary.needs_validation}
                </p>
              </div>
              <div className="space-y-0.5">
                <p className="text-xs text-muted-foreground">Bloqueados</p>
                <p className="text-xl font-semibold tabular-nums text-destructive">
                  {icpSummary.blocked}
                </p>
              </div>
            </div>
            {icpSummary.topBlockedReasons.length > 0 && (
              <div className="mt-3 pt-3 border-t border-border/50 space-y-1">
                <p className="text-xs text-muted-foreground">
                  Razones de bloqueo
                </p>
                <ul className="space-y-0.5">
                  {icpSummary.topBlockedReasons.map((reason, i) => (
                    <li key={i} className="text-xs text-muted-foreground truncate">
                      · {reason}
                    </li>
                  ))}
                  {icpSummary.hiddenReasonCount > 0 && (
                    <li className="text-xs text-muted-foreground italic">
                      +{icpSummary.hiddenReasonCount} más
                    </li>
                  )}
                </ul>
              </div>
            )}
          </SurfaceCard>
        );
      })()}

      {/* AGENT1-CORPORATE-TREE-1 — lote de una búsqueda en árbol: ramas sobre la tabla. */}
      <CorporateTreeBatchSections
        batchId={batch.id}
        batchMetadata={batch.metadata}
        candidates={candidates}
        relationships={corporateTreeRelationships}
        parentTree={corporateTreeParent}
        accountHubSpotIds={corporateTreeAccountHubSpotIds}
      />

      {/* «Competidores de una empresa» — las de menos de 200 empleados: se ven, no van a HubSpot. */}
      {competitorReference && <CompetitorJudgeNotice batchMetadata={batch.metadata} />}
      {/* El mapa de la referencia (todos sus países) y quién ya es cliente de UBITS; no frena la página. */}
      {competitorReference && (
        <div className="flex justify-end">
          <CompetitorFollowButton
            batchId={batch.id}
            initialFollowing={await isFollowingCompetitorReference(viewer.internalUserId, competitorReference)}
          />
        </div>
      )}
      {competitorReference && (
        <Suspense fallback={null}>
          <CompetitorMapSection reference={competitorReference} />
        </Suspense>
      )}
      <CompetitorSmallCompaniesSection batchMetadata={batch.metadata} candidates={candidates} />
      <CompetitorWithoutWebsiteSection batchMetadata={batch.metadata} />

      {/* Candidates table */}
      <SurfaceCard noPadding>
        <div className="flex items-center justify-between border-b border-border/60 px-5 py-3.5">
          <p className="min-w-0 truncate text-sm font-semibold text-foreground" title={candidatesPanel.headline}>
            {candidatesPanel.headline}
          </p>
          <div className="flex items-center gap-2">
            <Layers className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
            <span className="text-xs text-muted-foreground">
              {batch.target_count ? `Objetivo: ${batch.target_count}` : ''}
            </span>
          </div>
        </div>
        <CandidatesTableClient candidates={candidates} />
        {/*
          CUT4-C — el enlace a la cola oficial SOBREVIVE. Ya no compensa filas
          ocultas (no las hay): sigue siendo el acceso a la cola canónica de
          revisión acotada a este lote. El aviso de filas no listadas sólo
          aparece si la lectura paginada se quedó corta.
        */}
        {candidatesPanel.hasDurableCandidates && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-5 py-3">
            <p className="text-xs text-muted-foreground">
              {candidatesPanel.showReviewCallout
                ? candidatesPanel.calloutMessage
                : 'Las acciones de revisión se autorizan con la misma política que la cola de Prospectos.'}
            </p>
            <Link
              href={candidatesPanel.prospectosHref}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
            >
              Revisar en Prospectos
              <ArrowRightCircle className="h-3.5 w-3.5" />
            </Link>
          </div>
        )}
      </SurfaceCard>

      {otherIndustryCandidates.length > 0 && (
        <SurfaceCard className="p-4">
          <Collapsible>
            <CollapsibleTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  className="group/other-industry h-auto w-full justify-between whitespace-normal px-2 py-1.5 text-left text-muted-foreground"
                />
              }
            >
              <span className="flex flex-wrap items-center gap-2">
                <span>De otra industria ({otherIndustryCandidates.length})</span>
                {industrySplit && <Badge variant="warning">{industrySplit}</Badge>}
              </span>
              <ChevronDown
                aria-hidden
                className="transition-transform group-aria-expanded/other-industry:rotate-180 motion-reduce:transition-none"
              />
            </CollapsibleTrigger>
            <CollapsibleContent>
              <p className="mt-2 px-2 text-xs text-muted-foreground">
                Rumbo vio que estas empresas no son de la industria que se buscó y les corrigió la
                industria. Aparecen en la tabla de arriba para que decidas, pero no cuentan para la meta.
              </p>
              <ul className="mt-3 divide-y divide-border/60 px-2 text-xs">
                {otherIndustryCandidates.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="truncate font-medium text-foreground">{c.name}</span>
                    <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
                      {c.industry ?? 'Sin industria'}
                      <Badge variant="warning">{OTHER_INDUSTRY_LABEL}</Badge>
                    </span>
                  </li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        </SurfaceCard>
      )}

      {/*
        CUT4-C — estas filas YA NO están omitidas: se listan en la tabla de
        arriba como cualquier otra fila durable. Este bloque deja de ser una
        segunda tabla que las esconde y pasa a ser lo único que aporta de más:
        POR QUÉ el clasificador de calidad las señala.
      */}
      {qualityFlaggedCandidates.length > 0 && (
        <SurfaceCard className="p-4">
          <Collapsible>
            <CollapsibleTrigger
              render={
                <Button
                  variant="ghost"
                  size="sm"
                  className="group/quality h-auto w-full justify-between whitespace-normal px-2 py-1.5 text-left text-muted-foreground"
                />
              }
            >
              <span className="flex flex-wrap items-center gap-2">
                <span>Empresas señaladas por calidad ({qualityFlaggedCandidates.length})</span>
                <Badge variant="warning">Inactivas, disueltas, duplicadas o sin NIT</Badge>
              </span>
              <ChevronDown
                aria-hidden
                className="transition-transform group-aria-expanded/quality:rotate-180 motion-reduce:transition-none"
              />
            </CollapsibleTrigger>
            <CollapsibleContent>
          <p className="mt-2 px-2 text-xs text-muted-foreground">
            Estas empresas aparecen en la tabla de arriba. Aquí sólo se explica la
            señal de calidad; no cambia qué acciones autoriza la revisión.
          </p>
          <div className="mt-4 overflow-x-auto">
            <Table className="text-xs">
              <TableHeader>
                <TableRow>
                  <TableHead>Empresa</TableHead>
                  <TableHead>Razón social / Identificador</TableHead>
                  <TableHead>Ubicación</TableHead>
                  <TableHead>Señal / Motivo</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {qualityFlaggedCandidates.map((c) => {
                  const flags = c.review_flags ?? [];
                  const reasons: string[] = [];
                  if (flags.includes('liquidation_signal')) reasons.push('En liquidación');
                  if (flags.includes('inactive_company')) reasons.push('Inactiva');
                  if (flags.includes('possible_inactive')) {
                    const legalStatus = (c.legal_status || '').toLowerCase();
                    const inactiveKeywords = ['inactiva', 'cancelada', 'liquidada', 'disuelta', 'clausurada'];
                    if (inactiveKeywords.some((kw) => legalStatus.includes(kw))) {
                      reasons.push(`Posible inactiva (${c.legal_status})`);
                    }
                  }
                  if (c.duplicate_status === 'exact_duplicate') reasons.push('Duplicado exacto');
                  if (c.country_code === 'CO' && !c.tax_identifier && c.source_primary !== 'external_import') reasons.push('Sin NIT en CO');

                  const upperName = (c.name || '').toUpperCase();
                  const upperLegalName = (c.legal_name || '').toUpperCase();
                  const upperLegalStatus = (c.legal_status || '').toUpperCase();
                  const blacklistedKeywords = [
                    'EN LIQUIDACION',
                    'EN LIQUIDACIÓN',
                    'EN DISOLUCION',
                    'EN DISOLUCIÓN',
                    'LIQUIDADA',
                    'DISUELTA',
                    'CANCELADA',
                    'INACTIVA',
                  ];
                  blacklistedKeywords.forEach((kw) => {
                    if (upperName.includes(kw) || upperLegalName.includes(kw) || upperLegalStatus.includes(kw)) {
                      reasons.push(`Filtro nombre/estado: ${kw}`);
                    }
                  });

                  return (
                    <TableRow key={c.id}>
                      <TableCell className="font-medium text-foreground">{c.name}</TableCell>
                      <TableCell className="whitespace-normal font-mono">
                        {c.legal_name || '—'}
                        {c.tax_identifier && <span className="block text-xs text-muted-foreground">NIT/ID: {c.tax_identifier}</span>}
                      </TableCell>
                      <TableCell className="text-muted-foreground">{c.city || c.region || '—'}</TableCell>
                      <TableCell className="whitespace-normal">
                        <Badge variant="warning" className="h-auto whitespace-normal py-0.5 text-left">
                          {reasons.length > 0 ? reasons.join(', ') : 'Omitida por calidad'}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
            </CollapsibleContent>
          </Collapsible>
        </SurfaceCard>
      )}
    </div>
  );
}
