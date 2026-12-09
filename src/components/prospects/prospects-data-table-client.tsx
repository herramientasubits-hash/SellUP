'use client';

import Link from 'next/link';

import * as React from 'react';
import { useCorporateTreeAction } from '@/components/prospect-batches/corporate-tree/corporate-tree-search-panel';
import { useRouter } from 'next/navigation';
import { type ColumnDef } from '@tanstack/react-table';
import {
  Building2,
  Globe,
  Link2,
  ShieldCheck,
  ExternalLink,
  X,
  Info,
  CheckCircle2,
  UserPlus,
  Search,
} from "@/icons";
import { searchListHref } from '@/modules/prospect-batches/searches/search-rows';
import { Alert, AlertTitle } from '@/components/ui/alert';
import { Spinner } from '@/components/feedback/spinner';
import { Badge } from '@/components/ui/badge';
import {
  OTHER_INDUSTRY_LABEL,
  isIndustryReassigned,
  otherIndustryHint,
} from '@/modules/prospect-batches/industry-reassigned';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';

import { Progress } from '@/components/ui/progress';
import { formatProspectDate, isProspectCreatedToday, isProspectCreatedWithinDateRange } from '@/modules/prospect-batches/prospect-date-utils';
import {
  DateRangeColumnHeader,
  type DateRangeFilterValue,
} from '@/components/prospects/prospect-date-range-column-header';
import {
  DataTable,
  DataTableColumnHeader,
  type DataTableContextMenuItem,
  type DataTableBulkAction,
  type DataTableHandle,
  type DataTableListRowState,
} from '@/components/data-table';
import { ListItem } from '@/components/data-display/list-item';
import {
  QuickFilterChips,
  QuickFilterEmptyState,
  QuickFilterStrip,
  useQuickFilter,
  useWideViewport,
  type QuickFilterDefinition,
} from '@/components/filters/quick-filter-strip';
import {
  CountryCell,
  EmptyCell,
  ExternalIconLink,
  RowTitleButton,
  TextCell,
  countryName,
} from '@/components/shared/table-cells';
import {
  PROSPECT_COMPANY_GROUP,
  PROSPECT_SEARCH_GROUP,
  buildProspectCompanyColumns,
  prospectSizeLabel,
  type ProspectCompanyFields,
} from '@/components/prospects/prospect-company-columns';
import { presenceFilter } from '@/components/data-table';
import {
  ProspectStatusBadge,
  QualityCell,
  PROSPECT_COMPLETENESS_LABELS,
  prospectQuality,
  type ProspectCompleteness,
  StatusCell,
  getDisplayStatusKey,
  getFitEvaluation,
  type ProspectRow,
} from '@/components/prospects/prospect-table-cells';
import { buildProspectQuickFilters } from '@/components/prospects/prospect-quick-filters';
import { isAssignableCandidateStatus } from '@/modules/assignment/assignment-core';
import { AssignOwnerDrawer, type AssignableUser } from '@/components/assignment/assign-owner-drawer';
import { assignCandidatesToUser } from '@/modules/prospect-review/assign-actions';
import { CandidateRowActions } from '@/components/prospect-batches/candidate-row-actions';
import { CandidateDetailSheet } from '@/components/prospect-batches/candidate-detail-sheet';
import { getCandidateLinkedInUrl } from '@/modules/prospect-batches/candidate-linkedin-url';
import {
  isTerminalApprovalStatus,
  resolveRowActionAvailability,
} from '@/components/prospects/prospect-review-decision-utils';
import {
  FUTURE_ACTION_HINT,
  DISCARD_ACTION,
  MARK_DUPLICATE_ACTION,
  FUTURE_MORE_ACTIONS,
} from '@/components/prospects/prospect-review-actions';
import {
  LATAM_COUNTRIES,
  INDUSTRIES,
  VENDOR_CANDIDATE_SOURCE_LABELS,
  VENDOR_STRUCTURED_SOURCE_LABELS,
  isStructuredCandidate,
  type ProspectCandidateWithReviewer,
} from '@/modules/prospect-batches/types';
import { createClient } from '@/lib/supabase/client';
import { PROSPECTOS_TAB_ROUTE } from '@/config/navigation';
import { TeamFilterUrlButton } from '@/components/shared/scope-filters-client';
import type { ScopeFilterOptions } from '@/modules/access/commercial-scope-filter-options';
import { applyAssignedNow, markAssigned, type AssignedNow } from './assigned-now';
import { BulkReviewDialog, type BulkReviewMode } from './bulk-review-dialog';
import {
  PROSPECT_CANDIDATE_OPEN_EVENT,
  isCandidateReviewId,
  readCandidateReviewParam,
  stripCandidateReviewParam,
} from '@/modules/contact-enrichment/candidate-review-link';

// ── Derived types ──────────────────────────────────────────────

type Row = ProspectRow;

/** Cuánto espera la tabla a que llegue la fila pedida por la búsqueda general. */
const PENDING_OPEN_TTL_MS = 15_000;

// ── Constants ──────────────────────────────────────────────────

const NO_QUICK_FILTERS: QuickFilterDefinition<Row>[] = [];

// ── Helpers ────────────────────────────────────────────────────

function extractDomainFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const normalized = url.startsWith('http') ? url : `https://${url}`;
    const { hostname } = new URL(normalized);
    return hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
}

function getSectorDescription(candidate: Row): string | null {
  return (
    candidate.industry ??
    ((candidate.metadata?.enrichment as Record<string, unknown> | undefined)?.sector_description as
      | string
      | undefined) ??
    null
  );
}

/** El nombre de la fuente oficial de la que viene el candidato, si viene de una. */
function getOfficialSourceLabel(candidate: Row): string | null {
  const isChileOfficialCandidate =
    candidate.source_primary === 'datos_gob_cl' ||
    candidate.country_code === 'CL' ||
    (candidate.source_primary as string) === 'cl_res';
  if (isChileOfficialCandidate) return 'Fuente oficial Chile';
  if (isStructuredCandidate(candidate)) {
    return VENDOR_STRUCTURED_SOURCE_LABELS[candidate.source_primary ?? ''] ?? 'Fuente oficial';
  }
  return null;
}

// ── Columnas nuevas (propuesta 09-12) ─────────────────────────
// Ocultas de entrada en «Configurar tabla»; todo sale de la fila (sin HubSpot).

const ALREADY_IN_SELLUP_FILTER = presenceFilter('Ya está en SellUp', 'No está en SellUp');

/** Los datos de empresa de la fila, como los leen las columnas compartidas con «Lista». */
function companyFieldsOf(candidate: Row): ProspectCompanyFields {
  return {
    name: candidate.name,
    website: candidate.website,
    city: candidate.city,
    region: candidate.region,
    size: prospectSizeLabel(candidate.company_size, candidate.employee_count),
    // Como hoy en la ficha: la columna o, si no, la que trae la metadata.
    linkedinUrl: candidate.linkedin_url?.trim() || getCandidateLinkedInUrl(candidate.metadata),
    taxIdentifier: candidate.tax_identifier,
    taxIdentifierType: candidate.tax_identifier_type,
    // El suyo o el de su cuenta, igual que «Ver en HubSpot» (#978).
    hubspotCompanyId: candidate.matched_hubspot_company_id ?? candidate.account_hubspot_company_id ?? null,
  };
}

/** «Origen»: la fuente de la empresa, con su nombre de siempre. */
function sourceLabelOf(candidate: Row): string | null {
  const key = candidate.source_primary ?? null;
  if (!key) return null;
  return VENDOR_STRUCTURED_SOURCE_LABELS[key] ?? VENDOR_CANDIDATE_SOURCE_LABELS[key] ?? key;
}

/** La cuenta de SellUp con la que ya coincide (o en la que se convirtió). */
function sellupAccountIdOf(candidate: Row): string | null {
  return candidate.matched_account_id ?? candidate.converted_account_id ?? null;
}

// AGENT1-CUT4-C — la política de entradas de fila vive AHORA en
// `prospect-review-decision-utils` (`isTerminalApprovalStatus` /
// `resolveRowActionAvailability`), para que la ficha del lote importe
// literalmente la misma y no pueda divergir de esta cola. Estas dos funciones
// son adaptadores de la fila local a esa autoridad: no deciden nada por su
// cuenta.
//
// Q3F-5AZ.2G-1 — una fila es descartable sólo si es un candidato de producción
// limpia todavía en needs_review. Q3F-5AZ.2G-2 — marcar duplicado lo espeja.
// El drawer reevalúa la misma política antes de armar su confirmación.
function isDiscardEligible(candidate: Row): boolean {
  return resolveRowActionAvailability({
    status: candidate.status,
    recordOrigin: candidate.record_origin ?? null,
  }).canOfferDiscard;
}

function isMarkDuplicateEligible(candidate: Row): boolean {
  return resolveRowActionAvailability({
    status: candidate.status,
    recordOrigin: candidate.record_origin ?? null,
  }).canOfferMarkDuplicate;
}

// ── Date range filter ──────────────────────────────────────────
/** «Calidad»: de lo más completo a lo que no tiene evidencia. */
const QUALITY_ORDER: readonly ProspectCompleteness[] = ['complete', 'pending', 'no_evidence'];
const QUALITY_FILTER_OPTIONS = QUALITY_ORDER.map((value) => ({ value, label: PROSPECT_COMPLETENESS_LABELS[value] }));

// AGENT1-DISCARDED-TAB-PARITY-1 — <DateRangeColumnHeader> y su tipo de filtro
// vivían aquí como privados de este archivo. Se movieron sin cambios a
// `prospect-date-range-column-header.tsx` para que la tabla de "Descartadas"
// renderice EXACTAMENTE el mismo encabezado de "Fecha".

// ── Sub-components ─────────────────────────────────────────────
// Las celdas de calidad, duplicidad y estado viven en `prospect-table-cells.tsx`.

function getSourceBanner(sourceBatchType: string | undefined): string {
  if (!sourceBatchType) return 'Mostrando prospectos de la operación reciente';
  if (sourceBatchType === 'external_import') return 'Mostrando prospectos de la importación reciente';
  if (sourceBatchType === 'agent_1' || sourceBatchType === 'apollo') return 'Mostrando prospectos generados con IA';
  if (sourceBatchType === 'socrata_colombia') return 'Mostrando prospectos encontrados en RUES Colombia';
  if (sourceBatchType === 'datos_gob_cl') return 'Mostrando prospectos encontrados en fuente oficial Chile';
  if (sourceBatchType === 'denue_mexico') return 'Mostrando prospectos encontrados en DENUE México';
  if (sourceBatchType === 'manual') return 'Mostrando prospectos creados recientemente';
  return 'Mostrando prospectos de la operación reciente';
}

// ── Main Component ─────────────────────────────────────────────

interface ProspectsDataTableClientProps {
  candidates: ProspectCandidateWithReviewer[];
  sourceId?: string;
  sourceBatchType?: string;
  scopeFilterOptions?: ScopeFilterOptions;
  /** BULK-COMPANY-ASSIGNMENT-1 — usuarios activos a quienes se puede asignar. */
  assignableUsers?: AssignableUser[];
  currentUserId?: string;
  currentGroupId?: string;
  /**
   * Cierto si la lista llega ya filtrada por la URL (búsqueda, país, sector,
   * origen, estado o alcance): un vacío así no es «no hay prospectos», es «no
   * hay prospectos con estos filtros».
   */
  hasUrlFilters?: boolean;
}

export function ProspectsDataTableClient({
  candidates,
  sourceId,
  sourceBatchType,
  scopeFilterOptions,
  assignableUsers = [],
  currentUserId = '',
  currentGroupId = '',
  hasUrlFilters = false,
}: ProspectsDataTableClientProps) {
  const router = useRouter();

  // Lo recién asignado se ve al momento, sin esperar a que vuelva la página: la
  // fila quedaba con el responsable viejo hasta recargar (Prod 13-11). Cada
  // marca se ignora en cuanto la base ya dice lo mismo.
  const [assignedNow, setAssignedNow] = React.useState<AssignedNow>(
    () => new Map(),
  );
  const rows: Row[] = React.useMemo(
    () => applyAssignedNow(candidates as Row[], assignedNow),
    [candidates, assignedNow],
  );

  const [detailCandidate, setDetailCandidate] = React.useState<Row | null>(null);
  const [detailOpen, setDetailOpen] = React.useState(false);
  // Q3F-5AZ.2D-1-UX1 — row menu / context menu / selection bar "Aprobar"
  // opens the drawer with the inline confirmation armed instead of a normal
  // detail view. Cleared once the drawer applies it (or on any normal open).
  const [approveIntent, setApproveIntent] = React.useState(false);
  // Q3F-5AZ.2G-1 — the same entry points can open the drawer with the inline
  // DISCARD confirmation armed. Approve and discard intents are mutually
  // exclusive per open.
  const [discardIntent, setDiscardIntent] = React.useState(false);
  // Q3F-5AZ.2G-2 — the same entry points can open the drawer with the inline
  // MARK-DUPLICATE confirmation armed. Approve / discard / duplicate intents are
  // mutually exclusive per open.
  const [duplicateIntent, setDuplicateIntent] = React.useState(false);
  // BULK-COMPANY-ASSIGNMENT-1 — prospectos que se van a asignar a otra persona.
  const [assignRows, setAssignRows] = React.useState<Row[]>([]);
  const canAssign = assignableUsers.length > 0;
  // AGENT1-CORPORATE-TREE-1 — «Buscar en árbol» desde la fila.
  const corporateTree = useCorporateTreeAction();
  const corporateTreeMenuItem = corporateTree.menuItem;

  // Responsables presentes en la lista, para el embudo de la columna.
  const responsibleFilterOptions = React.useMemo(() => {
    const names = new Map<string, string>();
    for (const row of rows) {
      if (row.responsible && !names.has(row.responsible.id)) {
        names.set(row.responsible.id, row.responsible.name);
      }
    }
    return Array.from(names, ([value, label]) => ({ value, label })).sort((a, b) =>
      a.label.localeCompare(b.label, 'es'),
    );
  }, [rows]);

  // Q3F-5AZ.2E-1-UX1 — the side panel and the selection action bar must never
  // both be visible: opening the detail (from a row click, the row menu, the
  // context menu, or the selection bar itself) always clears the active table
  // selection first, which hides the bar (DataTable renders it only while
  // selectedCount > 0). Because selection is cleared on OPEN rather than on
  // close, it also never reappears once the drawer is dismissed.
  const dataTableRef = React.useRef<DataTableHandle>(null);

  // Los indicadores no aplican a la vista de una operación concreta
  // (`sourceId`): ahí manda el aviso de la operación. El «ahora» se fija al
  // montar para que el recuento no cambie de un render a otro.
  const [mountedAt] = React.useState(() => Date.now());
  const quickFilterDefinitions = React.useMemo(
    () => (sourceId ? NO_QUICK_FILTERS : buildProspectQuickFilters(mountedAt)),
    [sourceId, mountedAt],
  );
  const quick = useQuickFilter(rows, quickFilterDefinitions);
  const toggleQuickFilter = React.useCallback(
    (id: string) => {
      // Cambiar de indicador cambia la lista: lo marcado deja de tener sentido.
      dataTableRef.current?.clearSelection();
      quick.toggle(id);
    },
    [quick],
  );

  const openCandidateDetail = React.useCallback(
    (
      row: Row,
      options?: { approveIntent?: boolean; discardIntent?: boolean; duplicateIntent?: boolean },
    ) => {
      dataTableRef.current?.clearSelection();
      setDetailCandidate(row);
      setApproveIntent(options?.approveIntent ?? false);
      setDiscardIntent(options?.discardIntent ?? false);
      setDuplicateIntent(options?.duplicateIntent ?? false);
      setDetailOpen(true);
    },
    [],
  );

  // Búsqueda general (dueña 17-11): llega con `?candidate=<id>` (o con el evento, si la
  // tabla ya estaba montada) y abre esa ficha en cuanto la fila está en la lista.
  const [pendingOpenId, setPendingOpenId] = React.useState<string | null>(null);
  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const request = (candidateId: string) => setPendingOpenId(candidateId);
    const { pathname, search, hash } = window.location;
    const fromUrl = readCandidateReviewParam(search);
    if (fromUrl) {
      request(fromUrl);
      window.history.replaceState(null, '', stripCandidateReviewParam(`${pathname}${search}${hash}`));
    }
    const onOpen = (event: Event) => {
      const candidateId = (event as CustomEvent<{ candidateId?: unknown }>).detail?.candidateId;
      if (isCandidateReviewId(candidateId)) request(candidateId);
    };
    window.addEventListener(PROSPECT_CANDIDATE_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(PROSPECT_CANDIDATE_OPEN_EVENT, onOpen);
  }, []);
  // Si la fila no llega (ya la aprobaron o descartaron, u otro filtro), el pedido caduca:
  // no debe abrirse sola mucho después, al cambiar un filtro.
  React.useEffect(() => {
    if (!pendingOpenId) return;
    const timer = window.setTimeout(() => setPendingOpenId(null), PENDING_OPEN_TTL_MS);
    return () => window.clearTimeout(timer);
  }, [pendingOpenId]);
  // Ajuste durante el render (no en un efecto): en cuanto la fila pedida está, se abre.
  const pendingRow = pendingOpenId ? rows.find((r) => r.id === pendingOpenId) ?? null : null;
  if (pendingRow) {
    setPendingOpenId(null);
    setDetailCandidate(pendingRow);
    setApproveIntent(false);
    setDiscardIntent(false);
    setDuplicateIntent(false);
    setDetailOpen(true);
  }

  // ── Orchestrator polling (sourceId batch enrichment) ──────────
  const [batchStats, setBatchStats] = React.useState<{
    total: number;
    pending: number;
    enriching: number;
    completed: number;
    failed: number;
    skipped: number;
    possibleDuplicates: number;
  } | null>(null);

  const syncBatchStatus = React.useCallback(async () => {
    if (!sourceId) return;
    const supabase = createClient();
    const { data: batchCandidates, error } = await supabase
      .from('prospect_candidates')
      .select('id, metadata, duplicate_status, status')
      .eq('batch_id', sourceId);

    if (error || !batchCandidates) return;

    let pendingCount = 0;
    let enrichingCount = 0;
    let completedCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    let possibleDuplicateCount = 0;

    const pendingIds: string[] = [];

    for (const cand of batchCandidates) {
      const enrichment = cand.metadata?.enrichment || {};
      const estatus = enrichment.status;

      if (estatus === 'pending') {
        pendingCount++;
        pendingIds.push(cand.id);
      } else if (estatus === 'enriching' || estatus === 'processing') {
        enrichingCount++;
      } else if (estatus === 'completed') {
        completedCount++;
      } else if (estatus === 'failed') {
        failedCount++;
      } else if (
        estatus === 'skipped' ||
        estatus === 'skipped_duplicate' ||
        estatus === 'skipped_already_complete' ||
        estatus === 'no_required'
      ) {
        skippedCount++;
      }

      if (cand.duplicate_status === 'possible_duplicate') {
        possibleDuplicateCount++;
      }
    }

    setBatchStats({
      total: batchCandidates.length,
      pending: pendingCount,
      enriching: enrichingCount,
      completed: completedCount,
      failed: failedCount,
      skipped: skippedCount,
      possibleDuplicates: possibleDuplicateCount,
    });

    return { pendingIds, enrichingCount };
  }, [sourceId]);

  React.useEffect(() => {
    if (!sourceId) return;

    const initialTimer = setTimeout(() => {
      syncBatchStatus();
    }, 0);

    const interval = setInterval(async () => {
      const stats = await syncBatchStatus();
      if (!stats) return;
      router.refresh();
      if (stats.pendingIds.length === 0 && stats.enrichingCount === 0) {
        clearInterval(interval);
      }
    }, 5000);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(interval);
    };
  }, [sourceId, syncBatchStatus, router]);

  // ── Column definitions ────────────────────────────────────────
  const columns: ColumnDef<Row, unknown>[] = React.useMemo(
    () => [
      {
        id: 'name',
        accessorKey: 'name',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Empresa" />
        ),
        cell: ({ row }) => {
          const c = row.original;
          // Una sola línea: el nombre abre el detalle y a su lado van, como
          // iconos, la fuente oficial y los enlaces que salen de SellUp. La
          // ciudad y el dominio escrito se leen en el detalle y en la vista de
          // lista.
          const domain = c.website ? extractDomainFromUrl(c.website) : null;
          // Q3F-5BB.7D: surface the corporate LinkedIn (incl. Lusha's flat
          // metadata.linkedin_url) when present, from the canonical helper.
          const companyLinkedInUrl = getCandidateLinkedInUrl(c.metadata);
          const officialSource = getOfficialSourceLabel(c);

          return (
            <div className="flex min-w-0 flex-col">
            <div className="flex min-w-0 items-center gap-1">
              <RowTitleButton onClick={() => openCandidateDetail(c)} title={c.name}>
                {c.name}
              </RowTitleButton>
              {officialSource && (
                <span
                  role="img"
                  aria-label={officialSource}
                  title={officialSource}
                  className="flex size-5 shrink-0 items-center justify-center text-primary"
                >
                  <ShieldCheck aria-hidden="true" className="size-3.5" />
                </span>
              )}
              {c.website && (
                <ExternalIconLink
                  href={c.website}
                  icon={Globe}
                  label={`Abrir el sitio web de ${c.name}${domain ? ` (${domain})` : ''}`}
                />
              )}
              {companyLinkedInUrl && (
                <ExternalIconLink
                  href={companyLinkedInUrl}
                  icon={Link2}
                  label={`Abrir el LinkedIn de ${c.name}`}
                />
              )}
            </div>
            {/* De qué búsqueda salió (dueña 28-10): lleva a esa búsqueda en Búsquedas. */}
            {c.batch_id && c.batch?.name && (
              <Link
                href={searchListHref(c.batch_id)}
                title={`Ver la búsqueda «${c.batch.name}»`}
                className="truncate text-xs text-muted-foreground underline-offset-4 hover:text-primary hover:underline"
              >
                {c.batch.name}
              </Link>
            )}
            </div>
          );
        },
        size: 220,
        minSize: 180,
        enableHiding: false,
        // Texto libre: «contiene» y «con dato / sin dato».
        meta: { label: 'Empresa', popoverTitle: 'Empresa', filterVariant: 'text' },
      },
      {
        id: 'country_code',
        accessorKey: 'country_code',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="País" />
        ),
        cell: ({ row }) => <CountryCell code={row.original.country_code} />,
        size: 130,
        minSize: 110,
        meta: {
          label: 'País',
          popoverTitle: 'País',
          filterOptions: LATAM_COUNTRIES.map((c) => ({
            label: c.name,
            value: c.code,
          })),
        },
      },
      {
        id: 'industry',
        accessorKey: 'industry',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Sector" />
        ),
        cell: ({ row }) => {
          const sectorDescription = getSectorDescription(row.original);
          // La IA le corrigió la industria: sigue para revisar, pero no cuenta para la meta.
          const reassigned = isIndustryReassigned(row.original.metadata);
          if (!sectorDescription) return <EmptyCell label="Sin sector" />;
          if (!reassigned) {
            return (
              <span className="block truncate text-xs text-muted-foreground" title={sectorDescription}>
                {sectorDescription}
              </span>
            );
          }
          return (
            <span className="flex min-w-0 flex-col items-start gap-0.5" title={otherIndustryHint(sectorDescription)}>
              <span className="block max-w-full truncate text-xs text-muted-foreground">{sectorDescription}</span>
              <Badge variant="warning">{OTHER_INDUSTRY_LABEL}</Badge>
            </span>
          );
        },
        size: 140,
        minSize: 120,
        meta: {
          label: 'Sector',
          popoverTitle: 'Sector',
          filterOptions: INDUSTRIES.map((ind) => ({
            label: ind,
            value: ind,
          })),
        },
      },
      {
        // BULK-COMPANY-ASSIGNMENT-1 — el asignado o, si no hay, quien buscó.
        id: 'responsible',
        accessorFn: (row) => row.responsible?.name ?? '',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Responsable" />
        ),
        cell: ({ row }) => {
          const responsible = row.original.responsible;
          // Búsqueda de Growth o admin sin asignar: quien la lanzó no es su responsable
          // (la regla de aprobación lo exige), así que se dice tal cual.
          const launchedBy = row.original.launchedBy;
          if (!responsible && launchedBy) {
            return (
              <span
                className="block truncate text-xs text-text-muted"
                title={`Lanzada por ${launchedBy.name}. Asígnale un responsable para aprobarla.`}
              >
                Sin asignar
              </span>
            );
          }
          if (!responsible) return <EmptyCell label="Sin responsable" />;
          return (
            <span
              className="block truncate text-xs text-muted-foreground"
              title={responsible.isAssigned ? `${responsible.name} (asignada)` : responsible.name}
            >
              {responsible.name}
            </span>
          );
        },
        size: 140,
        minSize: 100,
        filterFn: (row, _columnId, filterValue: string[]) => {
          if (!filterValue || filterValue.length === 0) return true;
          const id = row.original.responsible?.id;
          return !!id && filterValue.includes(id);
        },
        meta: {
          label: 'Responsable',
          popoverTitle: 'Responsable',
          filterOptions: responsibleFilterOptions,
        },
      },
      {
        id: 'created_at',
        accessorKey: 'created_at',
        header: ({ column }) => (
          <DateRangeColumnHeader column={column} title="Fecha" />
        ),
        cell: ({ row }) => {
          const c = row.original;
          const isNew = c.created_at ? isProspectCreatedToday(c.created_at) : false;
          return (
            <div className="flex min-w-0 items-center gap-1.5">
              {c.created_at ? (
                <span className="shrink-0 text-xs text-muted-foreground whitespace-nowrap">
                  {formatProspectDate(c.created_at)}
                </span>
              ) : (
                <EmptyCell label="Sin fecha" />
              )}
              {isNew && (
                // Si la columna es angosta, «Nuevo» se recorta con «…» y el tooltip global
                // de texto recortado muestra la palabra completa (QA dueña 13-11).
                <Badge variant="success" className="min-w-0 max-w-full shrink">
                  <span className="truncate">Nuevo</span>
                </Badge>
              )}
            </div>
          );
        },
        filterFn: (row, _columnId, filterValue: DateRangeFilterValue) => {
          const { from, to } = (filterValue ?? {}) as DateRangeFilterValue;
          if (!from && !to) return true;
          const createdAt = row.original.created_at;
          if (!createdAt) return true;
          return isProspectCreatedWithinDateRange(createdAt, from, to);
        },
        size: 150,
        minSize: 120,
        meta: {
          label: 'Fecha',
          popoverTitle: 'Fecha de creación',
          disableFilter: true,
        },
      },
      {
        id: 'quality',
        accessorFn: (row) => prospectQuality(row).completeness,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Calidad" />
        ),
        cell: ({ row }) => <QualityCell candidate={row.original} />,
        size: 150,
        minSize: 130,
        sortingFn: (a, b, id) =>
          QUALITY_ORDER.indexOf(a.getValue(id) as ProspectCompleteness) -
          QUALITY_ORDER.indexOf(b.getValue(id) as ProspectCompleteness),
        meta: {
          label: 'Calidad',
          popoverTitle: 'Calidad',
          filterOptions: QUALITY_FILTER_OPTIONS,
        },
      },
      {
        id: 'display_status',
        accessorFn: (row) => getDisplayStatusKey(row),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Estado" />
        ),
        cell: ({ row }) => <StatusCell candidate={row.original} />,
        size: 180,
        minSize: 150,
        filterFn: 'arrIncludesSome',
        meta: {
          label: 'Estado',
          popoverTitle: 'Estado',
          filterOptions: [
            { value: 'needs_review', label: 'Necesita revisión' },
            { value: 'generated', label: 'Generado' },
            { value: 'normalized', label: 'Normalizado' },
            { value: 'validated', label: 'Validado para revisión' },
            { value: 'approved', label: 'Aprobado' },
            { value: 'discarded', label: 'Descartado' },
            { value: 'duplicate', label: 'Duplicado' },
            { value: 'converted_to_account', label: 'Convertido' },
            { value: 'enrichment_pending', label: 'Enriquecimiento pendiente' },
            { value: 'enriching', label: 'Enriqueciendo…' },
            { value: 'enrichment_failed', label: 'Enriquecimiento fallido' },
          ],
        },
      },
      // ── Propuesta 09-12: columnas nuevas, ocultas de entrada ──
      {
        id: 'domain',
        accessorFn: (row) => row.domain?.trim() || extractDomainFromUrl(row.website) || null,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Dominio" />,
        cell: ({ row }) => (
          <TextCell value={row.original.domain?.trim() || extractDomainFromUrl(row.original.website)} empty="Sin dominio" />
        ),
        size: 160,
        minSize: 120,
        meta: { label: 'Dominio', popoverTitle: 'Dominio', group: PROSPECT_COMPANY_GROUP, hiddenByDefault: true, filterVariant: 'text' },
      },
      {
        id: 'legal_name',
        accessorFn: (row) => row.legal_name?.trim() || null,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Razón social" />,
        cell: ({ row }) => <TextCell value={row.original.legal_name} empty="Sin razón social" />,
        size: 180,
        minSize: 120,
        meta: { label: 'Razón social', popoverTitle: 'Razón social', group: PROSPECT_COMPANY_GROUP, hiddenByDefault: true, filterVariant: 'text' },
      },
      {
        id: 'source',
        accessorFn: (row) => sourceLabelOf(row),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Origen" />,
        cell: ({ row }) => <TextCell value={sourceLabelOf(row.original)} empty="Sin origen" />,
        size: 140,
        minSize: 100,
        meta: { label: 'Origen', popoverTitle: 'Origen', group: PROSPECT_COMPANY_GROUP, hiddenByDefault: true, unboundedFacets: true },
      },
      ...buildProspectCompanyColumns<Row>(companyFieldsOf),
      {
        id: 'search',
        accessorFn: (row) => row.batch?.name?.trim() || null,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Búsqueda" />,
        cell: ({ row }) => {
          const c = row.original;
          if (!c.batch_id || !c.batch?.name) return <EmptyCell label="Sin búsqueda" />;
          return (
            <Link
              href={searchListHref(c.batch_id)}
              title={`Ver la búsqueda «${c.batch.name}»`}
              className="block truncate text-xs text-primary underline-offset-4 hover:underline"
            >
              {c.batch.name}
            </Link>
          );
        },
        size: 180,
        minSize: 120,
        meta: { label: 'Búsqueda', popoverTitle: 'Búsqueda', group: PROSPECT_SEARCH_GROUP, hiddenByDefault: true, unboundedFacets: true },
      },
      {
        id: 'search_created_by',
        accessorFn: (row) => row.search_created_by?.name ?? null,
        header: ({ column }) => <DataTableColumnHeader column={column} title="Creada por" />,
        cell: ({ row }) => <TextCell value={row.original.search_created_by?.name} empty="Sin dato" />,
        size: 140,
        minSize: 100,
        meta: { label: 'Creada por', popoverTitle: 'Quién lanzó la búsqueda', group: PROSPECT_SEARCH_GROUP, hiddenByDefault: true, unboundedFacets: true },
      },
      {
        id: 'already_in_sellup',
        accessorFn: (row) => sellupAccountIdOf(row),
        header: ({ column }) => <DataTableColumnHeader column={column} title="Ya en SellUp" />,
        cell: ({ row }) => {
          const accountId = sellupAccountIdOf(row.original);
          if (!accountId) return <EmptyCell label="No está en SellUp" />;
          return (
            <Link
              href={`/accounts/${accountId}`}
              title={`Ver la cuenta de ${row.original.name} en SellUp`}
              className="block truncate text-xs text-primary underline-offset-4 hover:underline"
            >
              Ver cuenta
            </Link>
          );
        },
        size: 120,
        minSize: 100,
        meta: {
          label: 'Ya en SellUp',
          popoverTitle: 'Ya está en SellUp',
          group: PROSPECT_SEARCH_GROUP,
          hiddenByDefault: true,
          ...ALREADY_IN_SELLUP_FILTER,
        },
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Acciones</span>,
        // Q3F-5AZ.2D-1-HF1 — the row menu "Aprobar" must never trigger the
        // shared legacy convert-and-approve directly. onApproveOverride redirects
        // it to the same safe drawer confirmation used by the context menu /
        // selection bar. Q3F-5AZ.2E-1: that confirmation now approves AND creates
        // the empresa through the SAFE server wrapper (admin gate + eligibility,
        // then delegation) — never the legacy action straight from a menu.
        cell: ({ row }) => (
          <CandidateRowActions
            candidate={row.original}
            onApproveOverride={() => openCandidateDetail(row.original, { approveIntent: true })}
            // Q3F-5AZ.2G-1 — three-dot "Descartar" must never call the legacy
            // discardCandidate directly on the Prospectos surface. It opens the
            // safe drawer confirmation (admin gate + eligibility, then delegation).
            onDiscardOverride={() => openCandidateDetail(row.original, { discardIntent: true })}
            // Q3F-5AZ.2G-2 — three-dot "Marcar como duplicado" must never call the
            // legacy markCandidateDuplicate directly on the Prospectos surface. It
            // opens the safe drawer confirmation (admin gate + eligibility, then
            // delegation).
            onMarkDuplicateOverride={() =>
              openCandidateDetail(row.original, { duplicateIntent: true })
            }
            onAssign={
              canAssign && isAssignableCandidateStatus(row.original.status)
                ? () => setAssignRows([row.original])
                : undefined
            }
            onViewSearch={row.original.batch_id ? () => router.push(searchListHref(row.original.batch_id)) : undefined}
          />
        ),
        size: 48,
        minSize: 48,
        enableSorting: false,
        enableHiding: false,
        enableColumnFilter: false,
        meta: { label: 'Acciones', disableFilter: true, disableSort: true },
      },
    ],
    [openCandidateDetail, responsibleFilterOptions, canAssign, router],
  );

  // ── Context menu ──────────────────────────────────────────────
  const contextMenu = React.useMemo(
    () => ({
      items: (row: Row): DataTableContextMenuItem[] => [
        {
          id: 'view',
          label: 'Ver detalle',
          icon: Info,
          onClick: () => openCandidateDetail(row),
        },
        ...(row.batch_id
          ? [
              {
                id: 'view-search',
                label: 'Ver búsqueda',
                icon: Search,
                onClick: () => router.push(searchListHref(row.batch_id)),
              },
            ]
          : []),
        ...(canAssign && isAssignableCandidateStatus(row.status)
          ? [
              {
                id: 'assign',
                label: 'Asignar a…',
                icon: UserPlus,
                onClick: () => setAssignRows([row]),
              },
            ]
          : []),
        // "Aprobar" never approves directly from the menu — it opens the
        // drawer with the inline confirmation armed; real eligibility is
        // evaluated there. Hidden only for unambiguous terminal states.
        ...(!isTerminalApprovalStatus(row.status)
          ? [
              {
                id: 'approve',
                label: 'Aprobar',
                icon: CheckCircle2,
                onClick: () => openCandidateDetail(row, { approveIntent: true }),
              },
            ]
          : []),
        // Q3F-5AZ.2G-1 — "Descartar" opens the drawer with the inline discard
        // confirmation armed (never discards directly). Offered only when the
        // row is genuinely discardable (needs_review, clean-production).
        ...(isDiscardEligible(row)
          ? [
              {
                id: 'discard',
                label: DISCARD_ACTION.label,
                icon: DISCARD_ACTION.icon,
                variant: 'destructive' as const,
                onClick: () => openCandidateDetail(row, { discardIntent: true }),
              },
            ]
          : []),
        // Q3F-5AZ.2G-2 — "Marcar duplicado" opens the drawer with the inline
        // duplicate confirmation armed (never marks directly). Offered only when
        // the row is genuinely markable (needs_review, clean-production).
        ...(isMarkDuplicateEligible(row)
          ? [
              {
                id: 'mark-duplicate',
                label: MARK_DUPLICATE_ACTION.label,
                icon: MARK_DUPLICATE_ACTION.icon,
                onClick: () => openCandidateDetail(row, { duplicateIntent: true }),
              },
            ]
          : []),
        ...(() => {
          const item = corporateTreeMenuItem({
            name: row.name,
            website: row.website,
            countryCode: row.country_code,
            candidateId: row.id,
          });
          return item ? [item] : [];
        })(),
        ...(row.website
          ? [
              {
                id: 'open-website',
                label: 'Abrir sitio web',
                icon: ExternalLink,
                separator: true as const,
                onClick: () => {
                  window.open(
                    row.website!.startsWith('http') ? row.website! : `https://${row.website}`,
                    '_blank',
                    'noopener,noreferrer',
                  );
                },
              },
            ]
          : []),
      ],
    }),
    [openCandidateDetail, canAssign, corporateTreeMenuItem, router],
  );

  // Prod 24-11 — aprobar / descartar varias de una vez (sólo las que siguen por revisar).
  const [bulkReview, setBulkReview] = React.useState<{ mode: BulkReviewMode; rows: Row[] } | null>(null);
  const openBulkReview = React.useCallback((mode: BulkReviewMode, selected: Row[]) => {
    const eligible = selected.filter(isDiscardEligible);
    if (eligible.length > 0) setBulkReview({ mode, rows: eligible });
  }, []);

  // ── Bulk actions ──────────────────────────────────────────────
  // Q3F-5AZ.2E-1-UX1 — the selection action bar mirrors the side panel
  // footer's hierarchy exactly (same copy/icons via prospect-review-actions.tsx):
  //   Ver detalle → Aprobar (primary) → Descartar → Más acciones (dropdown,
  //   all disabled) → Abrir sitios web.
  // Q3F-5AZ.2G-1 — Descartar is now enabled for exactly one eligible row (opens
  // the drawer's discard confirmation); 2+ selected or an ineligible row keeps
  // it disabled. Every "Más acciones" entry stays disabled (no new action).
  const bulkActions = React.useMemo<DataTableBulkAction<Row>[]>(
    () => [
      {
        id: 'view-detail',
        // Solo tiene sentido sobre una fila: con varias marcadas sale de la barra.
        scope: ['single'],
        label: 'Ver detalle',
        icon: Info,
        disabled: (rows) => rows.length !== 1,
        onClick: (rows) => openCandidateDetail(rows[0]),
      },
      {
        id: 'approve',
        label: 'Aprobar',
        icon: CheckCircle2,
        // Una sola: abre el panel con la confirmación armada. Varias (Prod 24-11): aprobación
        // en masa de las que siguen por revisar, con su propia confirmación.
        disabled: (rows) => (rows.length === 1 ? false : !rows.some(isDiscardEligible)),
        disabledLabel: (rows) => (rows.length > 1 ? 'Ninguna sigue por revisar' : undefined),
        onClick: (rows) => {
          if (rows.length === 1) {
            openCandidateDetail(rows[0], { approveIntent: true });
            return;
          }
          openBulkReview('approve', rows);
        },
      },
      {
        // Q3F-5AZ.2G-1 — single-selection discard: exactly one eligible row
        // opens the drawer with the discard confirmation armed. Bulk discard is
        // explicitly out of scope, so 2+ selected rows keep it disabled; a
        // single ineligible row is disabled too.
        id: 'discard',
        label: DISCARD_ACTION.label,
        icon: DISCARD_ACTION.icon,
        variant: 'destructive',
        disabled: (rows) => !rows.some(isDiscardEligible),
        disabledLabel: (rows) => (rows.length > 1 ? 'Ninguna sigue por revisar' : undefined),
        onClick: (rows) => {
          if (rows.length === 1 && isDiscardEligible(rows[0])) {
            openCandidateDetail(rows[0], { discardIntent: true });
            return;
          }
          // Prod 24-11 — descarte en masa con un solo motivo (p. ej. «Ya es cliente de Ubits»).
          openBulkReview('discard', rows);
        },
      },
      {
        id: 'more-actions',
        label: 'Más acciones',
        items: [
          {
            // Q3F-5AZ.2G-2 — single-selection mark-duplicate: exactly one eligible
            // row opens the drawer with the duplicate confirmation armed. Bulk
            // duplicate is explicitly out of scope, so 2+ selected rows keep it
            // disabled; a single ineligible row is disabled too.
            id: 'mark-duplicate',
            label: MARK_DUPLICATE_ACTION.label,
            icon: MARK_DUPLICATE_ACTION.icon,
            disabled: (rows) => rows.length !== 1 || !isMarkDuplicateEligible(rows[0]),
            disabledLabel: (rows) =>
              rows.length > 1 ? 'Marcar duplicado masivo pendiente' : FUTURE_ACTION_HINT,
            onClick: (rows) => {
              if (rows.length === 1 && isMarkDuplicateEligible(rows[0])) {
                openCandidateDetail(rows[0], { duplicateIntent: true });
              }
            },
          },
          ...FUTURE_MORE_ACTIONS.map((action, index) => ({
            id: `more-action-${index}`,
            label: action.label,
            icon: action.icon,
            disabled: () => true,
            disabledLabel: () => FUTURE_ACTION_HINT,
            onClick: () => {},
          })),
        ],
      },
      ...(canAssign
        ? [
            {
              // BULK-COMPANY-ASSIGNMENT-1 — repartir prospectos: uno o varios.
              id: 'assign',
              label: 'Asignar a…',
              icon: UserPlus,
              disabled: (rows: Row[]) => !rows.some((r) => isAssignableCandidateStatus(r.status)),
              onClick: (rows: Row[]) =>
                setAssignRows(rows.filter((r) => isAssignableCandidateStatus(r.status))),
            },
          ]
        : []),
      {
        id: 'open-websites',
        label: 'Abrir sitios web',
        icon: ExternalLink,
        disabled: (rows) => !rows.some((r) => r.website),
        onClick: (rows) => {
          rows.forEach((r) => {
            if (r.website) {
              window.open(
                r.website.startsWith('http') ? r.website : `https://${r.website}`,
                '_blank',
                'noopener,noreferrer',
              );
            }
          });
        },
      },
    ],
    [openCandidateDetail, openBulkReview, canAssign],
  );

  const isSourceFiltered = !!sourceId;

  // En pantalla ancha los indicadores van dentro de la barra de la tabla (no
  // gastan un renglón); en estrecha, en su franja encima.
  const isWide = useWideViewport();
  const showQuickFilters = !isSourceFiltered && rows.length > 0;
  const quickFilterGroup = {
    label: 'Indicadores de prospectos',
    options: quick.options,
    value: quick.activeId,
    onToggle: toggleQuickFilter,
  };

  // ── Vista de lista ────────────────────────────────────────────
  const renderListItem = React.useCallback(
    (row: Row, state: DataTableListRowState) => {
      const domain = row.website ? extractDomainFromUrl(row.website) : null;
      const evaluation = getFitEvaluation(row);
      return (
        <ListItem
          selected={state.selected}
          leading={state.checkbox}
          title={
            <RowTitleButton onClick={() => openCandidateDetail(row)} title={row.name}>
              {row.name}
            </RowTitleButton>
          }
          description={
            [
              [row.city, countryName(row.country_code)].filter(Boolean).join(', '),
              getSectorDescription(row),
              domain,
              evaluation.score !== null ? evaluation.text : null,
            ]
              .filter(Boolean)
              .join(' · ') || 'Sin país, sector ni sitio web'
          }
          meta={<ProspectStatusBadge candidate={row} />}
          actions={
            // Con «menú en cada fila» la tabla trae el suyo; si no, el de siempre.
            state.menu ?? (
              <CandidateRowActions
                candidate={row}
                onApproveOverride={() => openCandidateDetail(row, { approveIntent: true })}
                onDiscardOverride={() => openCandidateDetail(row, { discardIntent: true })}
                onMarkDuplicateOverride={() => openCandidateDetail(row, { duplicateIntent: true })}
                onAssign={
                  canAssign && isAssignableCandidateStatus(row.status)
                    ? () => setAssignRows([row])
                    : undefined
                }
              />
            )
          }
        />
      );
    },
    [openCandidateDetail, canAssign],
  );

  // ── Vacíos: cada uno dice por qué no hay filas y qué hacer ────
  // Sin `emptyState`, la tabla pone su propio aviso de «nada coincide con
  // estos filtros» junto a los chips, que ya traen «Limpiar todo».
  let emptyState: React.ReactNode;
  if (rows.length === 0 && isSourceFiltered) {
    emptyState = (
      <EmptyState
        variant="plain"
        icon={Building2}
        title="Esta operación no dejó prospectos nuevos"
        description="Puede que todos se omitieran por estar duplicados, por calidad o por falta de datos."
        action={
          <Button type="button" variant="outline" size="sm" onClick={() => router.push(PROSPECTOS_TAB_ROUTE)}>
            Ver todos los prospectos
          </Button>
        }
      />
    );
  } else if (rows.length === 0 && hasUrlFilters) {
    emptyState = (
      <EmptyState
        variant="plain"
        icon={Building2}
        title="Ningún prospecto con estos filtros"
        description="El enlace por el que llegaste trae filtros que dejan la lista vacía."
        action={
          <Button type="button" variant="outline" size="sm" onClick={() => router.push(PROSPECTOS_TAB_ROUTE)}>
            Limpiar filtros
          </Button>
        }
      />
    );
  } else if (rows.length === 0) {
    emptyState = (
      <EmptyState
        variant="plain"
        icon={Building2}
        title="No hay prospectos por revisar"
        description="Pídele empresas a Rumbo o importa un archivo desde las acciones de la pantalla. Aparecerán aquí para que decidas."
      />
    );
  } else if (quick.rows.length === 0 && quick.activeLabel) {
    emptyState = (
      <QuickFilterEmptyState
        icon={Building2}
        filterLabel={quick.activeLabel}
        noun="prospectos"
        onClear={quick.clear}
      />
    );
  }

  return (
    <>
      {corporateTree.panel}
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {/* Banner de operación reciente (sourceId activo) */}
        {isSourceFiltered && (
          <Alert variant="info" role="status" aria-live="polite" className="shrink-0 [&>div]:gap-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <div className="flex min-w-0 items-center gap-2.5">
                {batchStats && (batchStats.pending > 0 || batchStats.enriching > 0) && (
                  <Spinner size="sm" tone="primary" decorative />
                )}
                <AlertTitle className="min-w-0 text-sm font-medium">
                  {batchStats ? (
                    (batchStats.pending > 0 || batchStats.enriching > 0) ? (
                      `Importación completada. Estamos completando la información de ${batchStats.pending + batchStats.enriching} prospecto${batchStats.pending + batchStats.enriching !== 1 ? 's' : ''}…`
                    ) : (
                      `Importación completada. Se enriquecieron ${batchStats.completed} prospecto${batchStats.completed !== 1 ? 's' : ''} y ${batchStats.failed + batchStats.possibleDuplicates} requiere${batchStats.failed + batchStats.possibleDuplicates !== 1 ? 'n' : ''} revisión.`
                    )
                  ) : (
                    getSourceBanner(sourceBatchType)
                  )}
                </AlertTitle>
              </div>
              <Button
                type="button"
                variant="link"
                size="xs"
                onClick={() => router.push(PROSPECTOS_TAB_ROUTE)}
                className="shrink-0"
              >
                <X aria-hidden="true" />
                Ver todos los prospectos
              </Button>
            </div>
            {batchStats && (batchStats.pending > 0 || batchStats.enriching > 0) && (
              <div className="space-y-1.5">
                <Progress
                  value={batchStats.total > 0 ? ((batchStats.completed + batchStats.failed) / batchStats.total) * 100 : 0}
                  className="h-1.5"
                />
                <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span className="tabular-nums">
                    {batchStats.completed + batchStats.failed} de {batchStats.total} procesados
                  </span>
                  <span className="tabular-nums font-medium text-primary">
                    {batchStats.total > 0 ? Math.round(((batchStats.completed + batchStats.failed) / batchStats.total) * 100) : 0}%
                  </span>
                </div>
              </div>
            )}
          </Alert>
        )}

        {showQuickFilters && !isWide && (
          <QuickFilterStrip
            {...quickFilterGroup}
            icon={Building2}
            total={quick.total}
            noun={['prospecto por revisar', 'prospectos por revisar']}
            className="shrink-0"
          />
        )}

        <DataTable
          tableId="prospects"
          noun="prospectos"
          columnObject={PROSPECT_COMPANY_GROUP}
          getRowLabel={(row) => row.name}
          ref={dataTableRef}
          columns={columns}
          data={quick.rows}
          getRowId={(row) => row.id}
          title={quick.activeLabel ? `Por revisar · ${quick.activeLabel}` : 'Prospectos por revisar'}
          count={quick.rows.length}
          actions={
            <>
              {showQuickFilters && isWide && <QuickFilterChips {...quickFilterGroup} />}
              {scopeFilterOptions && !sourceId && (
                <TeamFilterUrlButton
                  scopeFilterOptions={scopeFilterOptions}
                  currentUserId={currentUserId}
                  currentGroupId={currentGroupId}
                />
              )}
            </>
          }
          enableRowSelection
          contextMenu={contextMenu}
          bulkActions={bulkActions}
          enableColumnReorder
          initialPageSize={20}
          fillHeight
          onRowClick={(row) => openCandidateDetail(row)}
          rowClickable
          renderListItem={renderListItem}
          emptyState={emptyState}
        />
      </div>

      <AssignOwnerDrawer
        open={assignRows.length > 0}
        onOpenChange={(open) => !open && setAssignRows([])}
        kind="candidates"
        items={assignRows.map((r) => ({
          id: r.id,
          name: r.name,
          // Sólo la asignación explícita: quien lanzó la búsqueda puede asignarse
          // a sí mismo (deja escrito el responsable que pide la aprobación).
          currentOwnerId: r.responsible?.isAssigned ? r.responsible.id : null,
        }))}
        users={assignableUsers}
        currentUserId={scopeFilterOptions?.currentUserId}
        onAssign={assignCandidatesToUser}
        onAssigned={({ ids, user }) => {
          dataTableRef.current?.clearSelection();
          if (ids.length > 0) setAssignedNow((prev) => markAssigned(prev, ids, user));
          router.refresh();
        }}
      />

      <BulkReviewDialog
        key={bulkReview ? `${bulkReview.mode}:${bulkReview.rows.map((r) => r.id).join(',')}` : 'closed'}
        mode={bulkReview?.mode ?? null}
        rows={bulkReview?.rows ?? []}
        onOpenChange={(open) => !open && setBulkReview(null)}
        onDone={() => {
          dataTableRef.current?.clearSelection();
          router.refresh();
        }}
      />

      <CandidateDetailSheet
        key={detailCandidate?.id ?? 'empty'}
        candidate={detailCandidate ? (rows.find((c) => c.id === detailCandidate.id) ?? detailCandidate) : null}
        open={detailOpen}
        onOpenChange={(open) => {
          if (!open) {
            setDetailCandidate(null);
            setApproveIntent(false);
            setDiscardIntent(false);
            setDuplicateIntent(false);
          }
        }}
        onCandidateUpdated={(updated) => {
          setDetailCandidate(updated);
        }}
        initialApproveIntent={approveIntent}
        onApproveIntentConsumed={() => setApproveIntent(false)}
        initialDiscardIntent={discardIntent}
        onDiscardIntentConsumed={() => setDiscardIntent(false)}
        initialDuplicateIntent={duplicateIntent}
        onDuplicateIntentConsumed={() => setDuplicateIntent(false)}
        onAssignRequest={
          canAssign && detailCandidate
            ? () => setAssignRows([rows.find((c) => c.id === detailCandidate.id) ?? detailCandidate])
            : undefined
        }
      />
    </>
  );
}
