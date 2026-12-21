'use client';

import { formatInAppZone } from '@/lib/format-date';
import { useCorporateTreeAction } from '@/components/prospect-batches/corporate-tree/corporate-tree-search-panel';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { type ColumnDef } from '@tanstack/react-table';
import { toast } from 'sonner';
import {
  Eye,
  Pencil,
  Archive,
  Building2,
  ExternalLink,
  UserSearch,
  Globe,
  Sparkles,
  SendHorizonal,
  UserPlus,
  Users,
  Link2,
  Folder,
  Tag,
  RotateCcw,
  PhoneCall,
} from "@/icons";
import Link from 'next/link';
import {
  requestOpenCompetitorsInChat,
  requestOpenReferenceSearchInChat,
  requestOpenRumboBulkInChat,
} from '@/modules/prospect-batches/agent-runs/agent-chat-events';
import { rumboBulkSelectionRows, type RumboBulkMode, type RumboBulkSelectedAccount } from '@/modules/prospect-batches/rumbo-bulk/rumbo-bulk-core';
import { readContactSearchAccessAction } from '@/modules/contact-enrichment/actions';
import { RumboIcon } from '@/components/chat/chat-mark';
import { RUMBO_ACTION_LABELS } from '@/components/ai/rumbo-labels';
import type { ComponentProps } from 'react';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { ArchiveAccountDialog } from './archive-account-dialog';
import {
  DataTable,
  DataTableColumnHeader,
  compareDateCells,
  countBucketFilter,
  presenceFilter,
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
  ExternalLinkCell,
  HubSpotRecordCell,
  RowTitleButton,
  TextCell,
  countryName,
} from '@/components/shared/table-cells';
import {
  ACCOUNT_NEXT_STEPS,
  ACCOUNT_NEXT_STEP_ORDER,
  resolveAccountNextStep,
  type AccountNextStepKey,
} from '@/modules/accounts/next-step';
import {
  INDUSTRIES,
  LATAM_COUNTRIES,
  SOURCE_LABELS,
  type AccountListItem,
  type InternalUserOption,
} from '@/modules/accounts/types';
import {
  EMPTY_ACCOUNT_LIST_SIGNALS,
  HUBSPOT_COMMERCIAL_STATUS_LABELS,
  HUBSPOT_COMMERCIAL_STATUS_ORDER,
  HUBSPOT_COMMERCIAL_STATUS_TONE,
  HUBSPOT_OWNER_CHECK_LABELS,
  enrichmentRunStatusLabel,
  lastActivityOf,
  type AccountListSignals,
  type HubSpotCommercialStatus,
  type HubSpotOwnerCheck,
  type LastActivitySource,
} from '@/modules/accounts/list-signals';
import { hubspotCompanyUrl } from '@/components/contact-enrichment/hubspot-company-url';
import type { ScopeFilterOptions } from '@/modules/access/commercial-scope-filter-options';
import { archiveAccounts, assignAccountsToUser } from '@/modules/accounts/actions';
import { AssignOwnerDrawer } from '@/components/assignment/assign-owner-drawer';
import { AccountEditDrawer } from './account-edit-drawer';
import { AccountDetailSheet } from './account-detail-sheet';
import { markAccountsListLeft } from '@/modules/accounts/accounts-list-return';
import { useDrawerBesideAgentFits } from '@/components/ai/use-drawer-beside-agent-fits';
import { FIRST_CALL_TAB_ID } from '@/modules/speech/first-call-links';
import { FIRST_CONTACT_VIEW_RESULT_EVENT } from '@/modules/speech/first-contact-runs-client';
import { readOpenAccountParam } from './open-account-link';
import { onOpenRecord } from '@/modules/global-search/open-record-link';
import { HubSpotCompanyPreviewSheet } from '@/components/hubspot/hubspot-company-preview-sheet';
import { onHubSpotOpen, readHubSpotParam } from '@/modules/hubspot-lookup/types';
import { ContactEnrichmentDrawer } from '@/components/contact-enrichment/contact-enrichment-drawer';
import { AccountsAgentChooser, type ChooserSelectionOptions } from './accounts-agent-chooser';
import { FirstContactPanelHost, type FirstContactTarget } from '@/components/first-call/first-contact-panel-host';
import type { ContactEnrichmentInitialCompany } from '@/components/contact-enrichment/contact-enrichment-drawer';
import { BulkContactEnrichmentDrawer } from '@/components/contact-enrichment/bulk-contact-enrichment-drawer';
import {
  ACCOUNTS_ALL_HREF,
  ACCOUNT_SALES_STATUSES,
  ACCOUNT_SALES_STATUS_CHIP_LABELS,
  isHubSpotSalesStatus,
  type AccountsListSelection,
} from '@/modules/accounts/sales-status';
import { clearAccountsSalesStatus, removeAccountsFromViews } from '@/modules/accounts/sales-status-actions';
import { MoveAccountsDrawer, type MoveSection } from './sales-status/move-accounts-drawer';
import { SalesStatusBadge } from './sales-status/sales-status-badge';
import { announceAccountViewsChanged } from './sales-status/account-views-events';

// ── Styles ─────────────────────────────────────────────────────

type BadgeVariant = NonNullable<ComponentProps<typeof Badge>['variant']>;

/** El siguiente paso de una fila (la página lo calcula; sin dato, el primero del recorrido). */
function nextStepOf(account: AccountListItem): AccountNextStepKey {
  return (
    account.next_step ??
    resolveAccountNextStep({
      archived: account.pipeline_status === 'archived',
      contactsTotal: 0,
      lastEnrichmentStatus: null,
      firstContactInProgress: false,
      firstContactPrepared: false,
    })
  );
}

function NextStepBadge({ step }: { step: AccountNextStepKey }) {
  const def = ACCOUNT_NEXT_STEPS[step];
  return <Badge variant={def.tone as BadgeVariant}>{def.label}</Badge>;
}

// ── Indicadores que filtran ────────────────────────────────────
// Lo que toca hacer (dueña 18-10: el estado guardado decía «Nueva» en casi todas):
// pulsarlos deja en la tabla sólo esas empresas.

const stepIn =
  (...keys: AccountNextStepKey[]) =>
  (account: AccountListItem) =>
    keys.includes(nextStepOf(account));

const ACCOUNT_QUICK_FILTERS: readonly QuickFilterDefinition<AccountListItem>[] = [
  {
    id: 'find_contacts',
    label: 'Buscar contactos',
    icon: UserSearch,
    tone: 'neutral',
    predicate: stepIn('find_contacts', 'finding_contacts'),
  },
  {
    id: 'review_contacts',
    label: 'Revisar contactos',
    icon: Eye,
    tone: 'warning',
    predicate: stepIn('review_contacts'),
  },
  {
    id: 'prepare_first_contact',
    label: 'Preparar primer contacto',
    icon: Sparkles,
    tone: 'brand',
    predicate: stepIn('prepare_first_contact', 'preparing_first_contact'),
  },
  {
    id: 'make_first_contact',
    label: 'Hacer el primer contacto',
    icon: SendHorizonal,
    tone: 'positive',
    predicate: stepIn('make_first_contact'),
  },
];

// ── Filter options ─────────────────────────────────────────────

const NEXT_STEP_FILTER_OPTIONS = ACCOUNT_NEXT_STEP_ORDER.map((value) => ({ value, label: ACCOUNT_NEXT_STEPS[value].label }));

const INDUSTRY_FILTER_OPTIONS = INDUSTRIES.map((i) => ({ value: i, label: i }));

const COUNTRY_FILTER_OPTIONS = LATAM_COUNTRIES.map((c) => ({
  value: c.code,
  label: c.name,
}));

const SOURCE_FILTER_OPTIONS = Object.entries(SOURCE_LABELS).map(([value, label]) => ({ value, label }));

const HUBSPOT_STATUS_FILTER_OPTIONS = HUBSPOT_COMMERCIAL_STATUS_ORDER.map((value) => ({
  value,
  label: HUBSPOT_COMMERCIAL_STATUS_LABELS[value],
}));

/** Estado (vistas de estado, migración 175): «Sin estado» y los de la propuesta. */
const SALES_STATUS_FILTER_OPTIONS = [
  { value: 'none', label: 'Sin estado' },
  { value: 'returned', label: 'Volvió: retomar' },
  ...ACCOUNT_SALES_STATUSES.map((value) => ({ value, label: ACCOUNT_SALES_STATUS_CHIP_LABELS[value] })),
];

function salesStatusKey(account: AccountListItem): string {
  if (!account.sales_status) return 'none';
  return account.sales_status_returned ? 'returned' : account.sales_status;
}

const HUBSPOT_OWNER_FILTER_OPTIONS = (Object.keys(HUBSPOT_OWNER_CHECK_LABELS) as HubSpotOwnerCheck[]).map((value) => ({
  value,
  label: HUBSPOT_OWNER_CHECK_LABELS[value],
}));

const HUBSPOT_LINK_FILTER = presenceFilter('Está en HubSpot', 'No está en HubSpot');
const LINKEDIN_FILTER = presenceFilter('Con LinkedIn', 'Sin LinkedIn');
/** Tramos de contactos: 0 · 1–2 · 3–5 · 6 o más. */
const CONTACT_COUNT_FILTER = countBucketFilter([0, 1, 3, 6]);
const COMMENT_COUNT_FILTER = countBucketFilter([0, 1, 3]);

const LAST_ACTIVITY_SOURCE_LABELS: Record<LastActivitySource, string> = {
  hubspot: 'HubSpot',
  sellup: 'SellUp',
};

/**
 * Objeto de cada columna en «Configurar tabla» (columna «Objeto»). Las que no
 * declaran grupo toman el de la tabla: Empresa.
 */
const HUBSPOT_GROUP = 'HubSpot';
const CONTACTS_GROUP = 'Contactos';
const COMPANY_GROUP = 'Empresa';

/** Las cifras de la fila (la página las calcula; sin ellas, en cero). */
function signalsOf(account: AccountListItem): AccountListSignals {
  return account.signals ?? EMPTY_ACCOUNT_LIST_SIGNALS;
}

function CountCell({ value }: { value: number }) {
  return (
    <span className={`block text-right text-xs tabular-nums ${value > 0 ? 'text-foreground' : 'text-muted-foreground'}`}>
      {value}
    </span>
  );
}

// ── Helpers ────────────────────────────────────────────────────

function formatDate(iso: string): string {
  return formatInAppZone(iso, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }, 'es-CO');
}

// ── Types ──────────────────────────────────────────────────────

type Row = AccountListItem;

// ── Main Component ─────────────────────────────────────────────

interface AccountsDataTableClientProps {
  accounts: AccountListItem[];
  users: InternalUserOption[];
  scopeFilterOptions?: ScopeFilterOptions;
  /** Agente 3 encendido: la fila ofrece «Preparar primer contacto». */
  firstCallEnabled?: boolean;
  /** Proveedores encendido: con empresas marcadas, Rumbo ofrece «Buscar proveedores». */
  supplierSearchEnabled?: boolean;
  /** Portal de HubSpot, para abrir la empresa desde la tabla (sin él, el de la sesión). */
  hubspotPortalId?: string | null;
  /** Propuesta 03-12: qué lista es (la principal, un estado, una vista tuya o todas). */
  selection?: AccountsListSelection;
  /** Título de la lista (el de la vista elegida en el menú). */
  listTitle?: string;
  /** Lista principal: cuántas empresas de tu alcance están en otras vistas («Ver todas»). */
  outsideMainCount?: number;
}

export function AccountsDataTableClient({
  accounts,
  users,
  scopeFilterOptions,
  firstCallEnabled = false,
  supplierSearchEnabled = false,
  hubspotPortalId = null,
  selection = { kind: 'main' },
  listTitle,
  outsideMainCount = 0,
}: AccountsDataTableClientProps) {
  const router = useRouter();
  // Archivar: cualquier usuario, sobre las empresas de su alcance (dueña 25-11). La lista ya
  // muestra sólo su alcance; el servidor y la RLS lo exigen igual.

  const [detailAccountId, setDetailAccountId] = React.useState<string | null>(null);
  const [detailOpen, setDetailOpen] = React.useState(false);
  // Con qué pestaña se abre el panel: «Resumen», salvo al volver del Agente 3 («Primer contacto»).
  const [detailTab, setDetailTab] = React.useState('resumen');
  // Empresa de HubSpot abierta en modo consulta (desde la búsqueda general: `?hubspot=<id>`).
  const [hubspotPreviewId, setHubspotPreviewId] = React.useState<string | null>(null);
  const [editingId, setEditingId] = React.useState<string | null>(null);
  const [archivingId, setArchivingId] = React.useState<string | null>(null);
  const [enrichCompany, setEnrichCompany] = React.useState<ContactEnrichmentInitialCompany | null>(null);
  // Las empresas con las que se abrió Rumbo desde la barra (su panel «¿Qué hacemos?»).
  const [rumboRows, setRumboRows] = React.useState<Row[]>([]);
  // Para «Volver» desde buscar contactos a «¿Qué hacemos?» con las mismas empresas.
  const [rumboOrigin, setRumboOrigin] = React.useState<Row[] | null>(null);
  // Agente 3: el panel del agente, abierto desde el menú, la barra o el panel de la empresa.
  const [firstContact, setFirstContact] = React.useState<FirstContactTarget | null>(null);
  // Bryan 01-12 — hay un panel de Rumbo abierto (buscar contactos o primer contacto): la ficha
  // abierta se corre a la izquierda y convive con él. En ventanas angostas no caben los dos:
  // una ficha a la vez, como antes (abrir Rumbo cierra la ficha).
  const besideFits = useDrawerBesideAgentFits();
  const rumboPanelOpen = besideFits && (enrichCompany !== null || firstContact !== null);
  const closeFirstContact = React.useCallback(() => setFirstContact(null), []);
  // AGENT1-CORPORATE-TREE-1 — «Buscar en árbol» desde la fila.
  const corporateTree = useCorporateTreeAction();
  const corporateTreeMenuItem = corporateTree.menuItem;
  // Propuesta 17-12 (2.5) — con varias marcadas: en cuáles puede buscar contactos (regla del
  // servidor por rol). Mientras no se sabe, la opción se ofrece y el servidor filtra igual.
  const [contactAccess, setContactAccess] = React.useState<{ key: string; allowedIds: ReadonlySet<string> } | null>(null);
  const rumboKey = rumboRows.length > 1 ? rumboRows.map((row) => row.id).join(',') : '';
  React.useEffect(() => {
    if (!rumboKey) return undefined;
    let cancelled = false;
    void readContactSearchAccessAction(rumboKey.split(','))
      .then((result) => {
        if (cancelled || !result.success || !result.allowedAccountIds) return;
        setContactAccess({ key: rumboKey, allowedIds: new Set(result.allowedAccountIds) });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [rumboKey]);
  const contactAccessFor = React.useCallback(
    (rows: readonly Row[]): ReadonlySet<string> | null =>
      contactAccess && contactAccess.key === rows.map((row) => row.id).join(',') ? contactAccess.allowedIds : null,
    [contactAccess],
  );
  const chooserSelection = React.useMemo<ChooserSelectionOptions>(() => {
    const allowed = rumboRows.length > 1 ? contactAccessFor(rumboRows) : null;
    const single = rumboRows.length === 1 ? rumboRows[0] : null;
    return {
      corporateTree: corporateTree.enabled,
      suppliers: supplierSearchEnabled,
      contactAccess: allowed
        ? { allowed: rumboRows.filter((row) => allowed.has(row.id)).length, skippedNames: rumboRows.filter((row) => !allowed.has(row.id)).map((row) => row.name) }
        : null,
      singleHasHubSpot: Boolean(single?.hubspot_company_id && String(single.hubspot_company_id).replace(/\D/g, '')),
      singleArchived: single?.pipeline_status === 'archived',
    };
  }, [rumboRows, contactAccessFor, corporateTree.enabled, supplierSearchEnabled]);
  // Propuesta 17-12 — Árbol, Competidores, Proveedores o Enriquecer en HubSpot con las
  // marcadas: por lotes (todas, sin tope de 20, sin archivadas) o «para una empresa» con
  // esa empresa ya puesta.
  const openCorporateTree = corporateTree.open;
  const openRumboProcess = React.useCallback(
    (mode: RumboBulkMode, rows: readonly Row[]) => {
      const notMounted = () => toast.error('Abre «Generar con Rumbo IA» en Empresas para lanzar esta búsqueda.');
      if (rows.length === 1 && mode !== 'hubspot_enrichment') {
        const row = rows[0];
        if (mode === 'corporate_tree') {
          openCorporateTree({ name: row.name, website: row.domain, countryCode: row.country_code, accountId: row.id });
          return;
        }
        const handled = requestOpenReferenceSearchInChat({ mode, accountId: row.id, name: row.name, countryCode: row.country_code });
        if (!handled) notMounted();
        return;
      }
      const accounts: RumboBulkSelectedAccount[] = rows.map((row) => ({
        id: row.id,
        name: row.name,
        domain: row.domain,
        countryCode: row.country_code,
        hubspotCompanyId: row.hubspot_company_id ?? null,
        archived: row.pipeline_status === 'archived',
      }));
      const handled = requestOpenRumboBulkInChat({ mode, selection: rumboBulkSelectionRows(mode, accounts), single: rows.length === 1 });
      if (!handled) notMounted();
    },
    [openCorporateTree],
  );
  const [bulkEnrichOpen, setBulkEnrichOpen] = React.useState(false);
  const [bulkEnrichAccounts, setBulkEnrichAccounts] = React.useState<Row[]>([]);
  // «Asignar a…»: las empresas a las que se les cambia el responsable.
  const [assignRows, setAssignRows] = React.useState<Row[]>([]);
  // «Mover a…» (estado o vista tuya): las empresas y con qué sección abre.
  const [moveRows, setMoveRows] = React.useState<Row[]>([]);
  const [moveSection, setMoveSection] = React.useState<MoveSection>('status');
  const openMove = React.useCallback((rows: Row[], section: MoveSection) => {
    setMoveSection(section);
    setMoveRows(rows);
  }, []);

  const dataTableRef = React.useRef<DataTableHandle>(null);

  const quick = useQuickFilter(accounts, ACCOUNT_QUICK_FILTERS);
  // Cambiar de indicador cambia la lista: lo marcado deja de tener sentido.
  const toggleQuickFilter = React.useCallback(
    (id: string) => {
      dataTableRef.current?.clearSelection();
      quick.toggle(id);
    },
    [quick],
  );

  // En pantalla ancha los indicadores van dentro de la barra de la tabla (no
  // gastan un renglón); en estrecha, en su franja encima.
  const isWide = useWideViewport();
  const quickFilterGroup = {
    label: 'Indicadores de empresas',
    options: quick.options,
    value: quick.activeId,
    onToggle: toggleQuickFilter,
  };

  const openDetail = React.useCallback((id: string, tab: string = 'resumen') => {
    setDetailTab(tab);
    setDetailAccountId(id);
    setDetailOpen(true);
  }, []);

  // Bryan 01-12 — al irse de la lista se deja una marca: la flecha ← de la página de la empresa
  // sabe así que puede volver con «Atrás» (filtros, página y scroll como estaban).
  React.useEffect(() => {
    const mark = () => {
      let storage: Storage | null = null;
      try {
        storage = window.sessionStorage;
      } catch {
        storage = null;
      }
      markAccountsListLeft(storage, Date.now());
    };
    window.addEventListener('pagehide', mark);
    return () => {
      window.removeEventListener('pagehide', mark);
      mark();
    };
  }, []);

  // `/accounts?abrir=<id>` (p. ej. al aprobar una empresa en «Por revisar»): se abre su
  // ficha y se quita el parámetro, para que recargar no la vuelva a abrir.
  React.useEffect(() => {
    const { accountId, rest } = readOpenAccountParam(window.location.search);
    if (accountId) {
      // Rationale: lee la dirección UNA vez al montar (no hay cascada de renders).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      openDetail(accountId);
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${rest}`);
    }
    // Búsqueda general estando ya en Empresas: abre la ficha lateral (no la página).
    return onOpenRecord('account', (id) => openDetail(id));
  }, [openDetail]);

  // `/accounts?hubspot=<Company ID>` (búsqueda general): la empresa de HubSpot en modo
  // consulta. Al montar se lee la dirección (y se quita el parámetro, para que recargar
  // no la vuelva a abrir); estando ya en Empresas, la búsqueda avisa con un evento.
  React.useEffect(() => {
    const { hubspotId, rest } = readHubSpotParam(window.location.search);
    if (hubspotId) {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${rest}`);
      // Rationale: lee la dirección UNA vez al montar (no hay cascada de renders).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHubspotPreviewId(hubspotId);
    }
    return onHubSpotOpen('company', (id) => {
      setDetailOpen(false);
      setHubspotPreviewId(id);
    });
  }, []);

  // Una preparación de Rumbo terminó (aunque se haya abierto desde el Centro de
  // procesos): en Empresas el resultado se ve en la ficha, en «Primer contacto».
  React.useEffect(() => {
    const onViewResult = (event: Event) => {
      const accountId = (event as CustomEvent<{ accountId?: string }>).detail?.accountId;
      if (!accountId) return;
      event.preventDefault();
      openDetail(accountId, FIRST_CALL_TAB_ID);
    };
    window.addEventListener(FIRST_CONTACT_VIEW_RESULT_EVENT, onViewResult);
    return () => window.removeEventListener(FIRST_CONTACT_VIEW_RESULT_EVENT, onViewResult);
  }, [openDetail]);


  // Los responsables que aparecen en la lista, para el embudo de la columna
  // cuando no hay opciones de equipo (si no, saldrían identificadores). La
  // columna «Responsable» es el filtro por persona de Empresas: por eso esta
  // tabla no lleva además el botón «Equipo».
  const ownerFilterOptions = React.useMemo(() => {
    const names = new Map<string, string>();
    for (const account of accounts) {
      if (account.owner_id && !names.has(account.owner_id)) {
        names.set(account.owner_id, account.owner_name ?? 'Sin nombre');
      }
    }
    return Array.from(names, ([value, label]) => ({ value, label })).sort((a, b) =>
      a.label.localeCompare(b.label, 'es'),
    );
  }, [accounts]);

  // ── Column definitions ────────────────────────────────────────
  // Dueño 17-11: todas las columnas se filtran. Visibles de entrada las de
  // siempre más «Empresa en HubSpot», «Última actividad» y «Próxima actividad
  // agendada»; el resto se pide desde «Configurar tabla».
  const columns: ColumnDef<Row, unknown>[] = React.useMemo(
    () => [
      {
        id: 'name',
        accessorKey: 'name',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Empresa" />
        ),
        cell: ({ row }) => (
          <RowTitleButton onClick={() => openDetail(row.original.id)}>
            {row.original.name}
          </RowTitleButton>
        ),
        size: 220,
        minSize: 180,
        enableHiding: false,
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
          filterOptions: COUNTRY_FILTER_OPTIONS,
        },
      },
      {
        id: 'industry',
        accessorKey: 'industry',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Industria" />
        ),
        cell: ({ row }) =>
          row.original.industry ? (
            <span
              className="block truncate text-xs text-muted-foreground"
              title={row.original.industry}
            >
              {row.original.industry}
            </span>
          ) : (
            <EmptyCell label="Sin industria" />
          ),
        size: 160,
        minSize: 120,
        meta: {
          label: 'Industria',
          popoverTitle: 'Industria',
          filterOptions: INDUSTRY_FILTER_OPTIONS,
        },
      },
      {
        id: 'domain',
        accessorKey: 'domain',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Dominio" />
        ),
        cell: ({ row }) => {
          const domain = row.original.domain;
          return domain ? (
            <ExternalLinkCell
              href={domain}
              icon={Globe}
              label={`Abrir el sitio web de ${row.original.name}`}
            >
              {domain}
            </ExternalLinkCell>
          ) : (
            <EmptyCell label="Sin dominio" />
          );
        },
        size: 160,
        minSize: 120,
        meta: { label: 'Dominio', popoverTitle: 'Dominio', filterVariant: 'text' },
      },
      {
        // Propuesta 03-12: el estado de la empresa (vistas de estado), compartido con el equipo.
        id: 'sales_status',
        accessorFn: (account) => salesStatusKey(account),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Estado" />
        ),
        cell: ({ row }) =>
          row.original.sales_status ? (
            <SalesStatusBadge
              status={row.original.sales_status}
              returned={row.original.sales_status_returned}
              title={row.original.sales_status_reason ?? undefined}
            />
          ) : (
            <EmptyCell label="Sin estado" />
          ),
        size: 160,
        minSize: 120,
        meta: {
          label: 'Estado',
          popoverTitle: 'Estado (lo ve todo el equipo)',
          group: COMPANY_GROUP,
          filterOptions: SALES_STATUS_FILTER_OPTIONS,
        },
      },
      {
        // LLAMATON-1 (decisión 4): la etiqueta del último llamatón, con filtro por corrida para todos.
        id: 'llamaton',
        accessorFn: (account) => account.llamaton_label ?? null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Llamatón" />
        ),
        cell: ({ row }) =>
          row.original.llamaton_label ? (
            <Badge variant="secondary" className="gap-1">
              <PhoneCall className="size-3" aria-hidden />
              {row.original.llamaton_label}
            </Badge>
          ) : (
            <EmptyCell label="No vino de un llamatón" />
          ),
        size: 140,
        minSize: 110,
        meta: { label: 'Llamatón', popoverTitle: 'Llamatón (corrida que la trajo)', group: COMPANY_GROUP, unboundedFacets: true },
      },
      {
        // LLAMATON-2 (decisión 5): «Con pendientes del anterior», el trabajo que dejó quien la tenía.
        id: 'llamaton_previous',
        accessorFn: (account) => (account.llamaton_previous ? `De ${account.llamaton_previous.name}` : null),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Pendientes del anterior" />
        ),
        cell: ({ row }) =>
          row.original.llamaton_previous ? (
            <Badge variant="outline" className="gap-1">
              De {row.original.llamaton_previous.name} · {row.original.llamaton_previous.pending}
            </Badge>
          ) : (
            <EmptyCell label="Sin pendientes de otra persona" />
          ),
        size: 170,
        minSize: 120,
        meta: {
          label: 'Pendientes del anterior',
          popoverTitle: 'Con pendientes del anterior (llamatón)',
          group: COMPANY_GROUP,
          unboundedFacets: true,
        },
      },
      {
        // Propuesta 03-12: la vista tuya en la que está (solo tú la ves).
        id: 'personal_view',
        accessorFn: (account) => account.personal_view?.name ?? null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Tu vista" />
        ),
        cell: ({ row }) =>
          row.original.personal_view ? (
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <Folder className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{row.original.personal_view.name}</span>
            </span>
          ) : (
            <EmptyCell label="En ninguna" />
          ),
        size: 160,
        minSize: 110,
        meta: { label: 'Tu vista', popoverTitle: 'Tu vista (solo tú la ves)', group: COMPANY_GROUP, hiddenByDefault: true, unboundedFacets: true },
      },
      {
        id: 'hubspot_company_id',
        accessorFn: (account) => account.hubspot_company_id?.trim() || null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Empresa en HubSpot" />
        ),
        cell: ({ row }) => {
          const companyId = row.original.hubspot_company_id?.trim();
          if (!companyId) return <EmptyCell label="No está en HubSpot" />;
          return (
            <HubSpotRecordCell
              recordId={companyId}
              href={hubspotCompanyUrl(companyId, hubspotPortalId)}
              label={`Abrir ${row.original.name} en HubSpot`}
            />
          );
        },
        size: 150,
        minSize: 120,
        meta: {
          label: 'Empresa en HubSpot',
          popoverTitle: 'Empresa en HubSpot',
          ...HUBSPOT_LINK_FILTER,
        },
      },
      {
        id: 'next_step',
        accessorFn: (account) => nextStepOf(account),
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Siguiente paso" />
        ),
        cell: ({ row }) => <NextStepBadge step={nextStepOf(row.original)} />,
        sortingFn: (a, b) =>
          ACCOUNT_NEXT_STEP_ORDER.indexOf(nextStepOf(a.original)) - ACCOUNT_NEXT_STEP_ORDER.indexOf(nextStepOf(b.original)),
        size: 220,
        minSize: 180,
        meta: {
          label: 'Siguiente paso',
          popoverTitle: 'Siguiente paso',
          filterOptions: NEXT_STEP_FILTER_OPTIONS,
        },
      },
      {
        id: 'owner_id',
        accessorKey: 'owner_id',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Responsable" />
        ),
        cell: ({ row }) =>
          row.original.owner_name ? (
            <span className="block truncate text-xs text-muted-foreground" title={row.original.owner_name}>
              {row.original.owner_name}
            </span>
          ) : (
            <EmptyCell label="Sin responsable" />
          ),
        size: 140,
        minSize: 100,
        // El filtro por defecto: con «(Vacío)» salen las empresas sin responsable.
        meta: {
          label: 'Responsable',
          popoverTitle: 'Responsable',
          filterOptions:
            scopeFilterOptions?.showScopeFilters && scopeFilterOptions.users.length > 0
              ? scopeFilterOptions.users.map((u) => ({
                  value: u.id,
                  label:
                    u.full_name && u.email
                      ? `${u.full_name} (${u.email})`
                      : (u.full_name ?? u.email ?? u.id.slice(0, 8)),
                }))
              : ownerFilterOptions,
        },
      },
      {
        id: 'last_activity',
        accessorFn: (account) => lastActivityOf(signalsOf(account))?.at ?? null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Última actividad" />
        ),
        cell: ({ row }) => {
          const last = lastActivityOf(signalsOf(row.original));
          if (!last) return <EmptyCell label="Sin actividad" />;
          return (
            <span className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap text-xs">
              <span className="text-foreground">{formatDate(last.at)}</span>
              <span className="truncate text-muted-foreground">{LAST_ACTIVITY_SOURCE_LABELS[last.source]}</span>
            </span>
          );
        },
        sortingFn: (a, b, id) => compareDateCells(a.getValue(id), b.getValue(id)),
        size: 150,
        minSize: 130,
        meta: {
          label: 'Última actividad',
          popoverTitle: 'Última actividad (HubSpot o SellUp)',
          filterVariant: 'date',
        },
      },
      {
        id: 'next_activity',
        accessorFn: (account) => signalsOf(account).hubspotNextActivityAt,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Próxima actividad agendada" />
        ),
        cell: ({ row }) => {
          const next = signalsOf(row.original).hubspotNextActivityAt;
          return next ? (
            <span className="whitespace-nowrap text-xs text-foreground">{formatDate(next)}</span>
          ) : (
            <EmptyCell label="Sin agendar" />
          );
        },
        sortingFn: (a, b, id) => compareDateCells(a.getValue(id), b.getValue(id)),
        size: 170,
        minSize: 130,
        meta: {
          label: 'Próxima actividad agendada',
          popoverTitle: 'Próxima actividad agendada (HubSpot)',
          filterVariant: 'date',
          datePresets: 'future',
        },
      },
      {
        id: 'created_at',
        accessorKey: 'created_at',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Creación" />
        ),
        cell: ({ row }) => (
          <span className="text-xs text-muted-foreground">
            {formatDate(row.original.created_at)}
          </span>
        ),
        sortingFn: (a, b, id) => compareDateCells(a.getValue(id), b.getValue(id)),
        size: 110,
        minSize: 90,
        meta: { label: 'Creación', popoverTitle: 'Fecha de creación', filterVariant: 'date' },
      },
      // ── HubSpot (ocultas) ──
      {
        id: 'hubspot_status',
        accessorFn: (account) => signalsOf(account).hubspotStatus,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Estado comercial" />
        ),
        cell: ({ row }) => {
          const status = signalsOf(row.original).hubspotStatus;
          return (
            <Badge variant={HUBSPOT_COMMERCIAL_STATUS_TONE[status] as BadgeVariant}>
              {HUBSPOT_COMMERCIAL_STATUS_LABELS[status]}
            </Badge>
          );
        },
        sortingFn: (a, b, id) =>
          HUBSPOT_COMMERCIAL_STATUS_ORDER.indexOf(a.getValue(id) as HubSpotCommercialStatus) -
          HUBSPOT_COMMERCIAL_STATUS_ORDER.indexOf(b.getValue(id) as HubSpotCommercialStatus),
        size: 170,
        minSize: 130,
        meta: {
          label: 'Estado comercial',
          popoverTitle: 'Estado comercial en HubSpot',
          group: HUBSPOT_GROUP,
          hiddenByDefault: true,
          filterOptions: HUBSPOT_STATUS_FILTER_OPTIONS,
        },
      },
      {
        id: 'hubspot_owner_check',
        accessorFn: (account) => account.hubspot_owner_check ?? 'unknown',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Dueño en HubSpot" />
        ),
        cell: ({ row }) => {
          const check = row.original.hubspot_owner_check ?? 'unknown';
          const email = row.original.hubspot_owner_email;
          if (check === 'unknown') return <EmptyCell label="Sin dato" />;
          return (
            <span
              className={`block truncate text-xs ${check === 'match' ? 'text-muted-foreground' : 'text-warning-foreground dark:text-warning'}`}
              title={email ?? undefined}
            >
              {HUBSPOT_OWNER_CHECK_LABELS[check]}
              {check !== 'match' && email ? ` · ${email}` : ''}
            </span>
          );
        },
        size: 190,
        minSize: 130,
        meta: {
          label: 'Dueño en HubSpot',
          popoverTitle: '¿El responsable es el dueño en HubSpot?',
          group: HUBSPOT_GROUP,
          hiddenByDefault: true,
          filterOptions: HUBSPOT_OWNER_FILTER_OPTIONS,
        },
      },
      // ── Contactos (ocultas) ──
      {
        id: 'contacts_approved',
        accessorFn: (account) => signalsOf(account).contactsApproved,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Contactos aprobados" align="right" />
        ),
        cell: ({ row }) => <CountCell value={signalsOf(row.original).contactsApproved} />,
        size: 150,
        minSize: 110,
        meta: { label: 'Contactos aprobados', popoverTitle: 'Contactos aprobados', group: CONTACTS_GROUP, hiddenByDefault: true, ...CONTACT_COUNT_FILTER },
      },
      {
        id: 'contacts_pending',
        accessorFn: (account) => signalsOf(account).contactsPending,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Contactos por revisar" align="right" />
        ),
        cell: ({ row }) => <CountCell value={signalsOf(row.original).contactsPending} />,
        size: 150,
        minSize: 110,
        meta: { label: 'Contactos por revisar', popoverTitle: 'Contactos por revisar', group: CONTACTS_GROUP, hiddenByDefault: true, ...CONTACT_COUNT_FILTER },
      },
      {
        id: 'contacts_rejected',
        accessorFn: (account) => signalsOf(account).contactsRejected,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Contactos rechazados" align="right" />
        ),
        cell: ({ row }) => <CountCell value={signalsOf(row.original).contactsRejected} />,
        size: 150,
        minSize: 110,
        meta: { label: 'Contactos rechazados', popoverTitle: 'Contactos rechazados', group: CONTACTS_GROUP, hiddenByDefault: true, ...CONTACT_COUNT_FILTER },
      },
      {
        id: 'last_enrichment',
        accessorFn: (account) => signalsOf(account).lastEnrichmentAt,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Última búsqueda de contactos" />
        ),
        cell: ({ row }) => {
          const signals = signalsOf(row.original);
          if (!signals.lastEnrichmentAt) return <EmptyCell label="Nunca" />;
          const status = enrichmentRunStatusLabel(signals.lastEnrichmentStatus);
          return (
            <span className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap text-xs">
              <span className="text-foreground">{formatDate(signals.lastEnrichmentAt)}</span>
              {status && <span className="truncate text-muted-foreground">{status}</span>}
            </span>
          );
        },
        sortingFn: (a, b, id) => compareDateCells(a.getValue(id), b.getValue(id)),
        size: 200,
        minSize: 150,
        meta: {
          label: 'Última búsqueda de contactos',
          popoverTitle: 'Última búsqueda de contactos (Agente 2)',
          group: CONTACTS_GROUP,
          hiddenByDefault: true,
          filterVariant: 'date',
        },
      },
      // ── Datos de la empresa (ocultas) ──
      {
        id: 'source',
        accessorKey: 'source',
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Origen" />
        ),
        cell: ({ row }) => (
          <span className="block truncate text-xs text-muted-foreground">
            {SOURCE_LABELS[row.original.source] ?? row.original.source}
          </span>
        ),
        size: 120,
        minSize: 100,
        meta: { label: 'Origen', popoverTitle: 'Origen', group: COMPANY_GROUP, hiddenByDefault: true, filterOptions: SOURCE_FILTER_OPTIONS },
      },
      {
        id: 'city',
        accessorFn: (account) => account.city?.trim() || null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Ciudad" />
        ),
        cell: ({ row }) => <TextCell value={row.original.city} empty="Sin ciudad" />,
        size: 130,
        minSize: 100,
        meta: { label: 'Ciudad', popoverTitle: 'Ciudad', group: COMPANY_GROUP, hiddenByDefault: true, unboundedFacets: true },
      },
      {
        id: 'company_size',
        accessorFn: (account) => account.company_size?.trim() || null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Tamaño" />
        ),
        cell: ({ row }) => <TextCell value={row.original.company_size} empty="Sin tamaño" />,
        size: 120,
        minSize: 100,
        meta: { label: 'Tamaño', popoverTitle: 'Tamaño', group: COMPANY_GROUP, hiddenByDefault: true, unboundedFacets: true },
      },
      {
        id: 'linkedin_url',
        accessorFn: (account) => account.linkedin_url?.trim() || null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="LinkedIn" />
        ),
        cell: ({ row }) => {
          const url = row.original.linkedin_url?.trim();
          return url ? (
            <ExternalLinkCell href={url} icon={Link2} label={`Abrir el LinkedIn de ${row.original.name}`}>
              LinkedIn
            </ExternalLinkCell>
          ) : (
            <EmptyCell label="Sin LinkedIn" />
          );
        },
        size: 120,
        minSize: 100,
        meta: { label: 'LinkedIn', popoverTitle: 'LinkedIn de la empresa', group: COMPANY_GROUP, hiddenByDefault: true, ...LINKEDIN_FILTER },
      },
      {
        id: 'website',
        accessorFn: (account) => account.website?.trim() || null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Página web" />
        ),
        cell: ({ row }) => {
          const website = row.original.website?.trim();
          return website ? (
            <ExternalLinkCell href={website} icon={Globe} label={`Abrir la página web de ${row.original.name}`}>
              {website}
            </ExternalLinkCell>
          ) : (
            <EmptyCell label="Sin página web" />
          );
        },
        size: 170,
        minSize: 120,
        meta: { label: 'Página web', popoverTitle: 'Página web', group: COMPANY_GROUP, hiddenByDefault: true, filterVariant: 'text' },
      },
      {
        id: 'tax_identifier',
        accessorFn: (account) => account.tax_identifier?.trim() || null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Identificación fiscal" />
        ),
        cell: ({ row }) => {
          const tax = row.original.tax_identifier?.trim();
          if (!tax) return <EmptyCell label="Sin identificación" />;
          const type = row.original.tax_identifier_type;
          return (
            <span className="block truncate text-xs tabular-nums text-foreground" title={type ? `${type} ${tax}` : tax}>
              {type ? `${type} ${tax}` : tax}
            </span>
          );
        },
        size: 160,
        minSize: 120,
        meta: { label: 'Identificación fiscal', popoverTitle: 'Identificación fiscal (NIT, RFC…)', group: COMPANY_GROUP, hiddenByDefault: true, filterVariant: 'text' },
      },
      {
        id: 'created_by',
        accessorFn: (account) => account.created_by_name ?? null,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Creada por" />
        ),
        cell: ({ row }) => <TextCell value={row.original.created_by_name} empty="Sin dato" />,
        size: 140,
        minSize: 100,
        meta: { label: 'Creada por', popoverTitle: 'Creada por', group: COMPANY_GROUP, hiddenByDefault: true, unboundedFacets: true },
      },
      {
        id: 'comments',
        accessorFn: (account) => signalsOf(account).comments,
        header: ({ column }) => (
          <DataTableColumnHeader column={column} title="Comentarios" align="right" />
        ),
        cell: ({ row }) => <CountCell value={signalsOf(row.original).comments} />,
        size: 120,
        minSize: 100,
        meta: { label: 'Comentarios', popoverTitle: 'Comentarios', group: COMPANY_GROUP, hiddenByDefault: true, ...COMMENT_COUNT_FILTER },
      },
    ],
    [openDetail, scopeFilterOptions, ownerFilterOptions, hubspotPortalId],
  );

  // ── Context menu ──────────────────────────────────────────────
  const contextMenu = React.useMemo(
    () => ({
      items: (row: Row): DataTableContextMenuItem[] => {
        const items: DataTableContextMenuItem[] = [
          {
            id: 'view',
            label: 'Ver detalle',
            icon: Eye,
            onClick: () => openDetail(row.id),
          },
          {
            id: 'edit',
            label: 'Editar empresa',
            icon: Pencil,
            onClick: () => setEditingId(row.id),
          },
          {
            id: 'assign',
            label: 'Asignar a…',
            icon: UserPlus,
            onClick: () => setAssignRows([row]),
          },
          ...(firstCallEnabled && row.pipeline_status !== 'archived'
            ? [
                {
                  id: 'first-call',
                  label: RUMBO_ACTION_LABELS.prepareFirstContact,
                  icon: RumboIcon,
                  variant: 'ai' as const,
                  onClick: () => setFirstContact({ kind: 'account', accountId: row.id }),
                },
              ]
            : []),
          {
            id: 'enrich-contacts',
            label: RUMBO_ACTION_LABELS.findContacts,
            icon: RumboIcon,
            variant: 'ai',
            onClick: () => setEnrichCompany({
              name: row.name,
              domain: row.domain,
              country: row.country,
              countryCode: row.country_code,
              sellupAccountId: row.id,
            }),
          },
        ];
        const treeItem = corporateTreeMenuItem({
          name: row.name,
          website: row.domain,
          countryCode: row.country_code,
          accountId: row.id,
        });
        if (treeItem) items.push(treeItem);
        // «Competidores de una empresa» con esta cuenta como referencia (abre el chat).
        items.push({
          id: 'competitors',
          label: 'Buscar competidores',
          icon: Users,
          onClick: () => {
            if (!requestOpenCompetitorsInChat(row.id)) {
              toast.error('Abre «Generar con Rumbo IA» para buscar sus competidores.');
            }
          },
        });

        // Propuesta 03-12: cambiar el estado (lo ve el equipo) o mover a una vista tuya.
        items.push(
          {
            id: 'sales-status',
            label: 'Cambiar estado',
            icon: Tag,
            separator: true,
            disabled: isHubSpotSalesStatus(row.sales_status),
            onClick: () => openMove([row], 'status'),
          },
          {
            id: 'move-to-view',
            label: row.personal_view ? 'Mover a otra vista tuya' : 'Mover a una vista tuya',
            icon: Folder,
            onClick: () => openMove([row], 'view'),
          },
        );

        items.push({
          id: 'archive',
          label: 'Archivar empresa',
          icon: Archive,
          variant: 'destructive' as const,
          separator: true,
          onClick: () => setArchivingId(row.id),
        });

        if (row.domain) {
          items.push({
            id: 'open-website',
            label: 'Abrir sitio web',
            icon: ExternalLink,
            separator: true,
            onClick: () => {
              window.open(
                `https://${row.domain}`,
                '_blank',
                'noopener,noreferrer',
              );
            },
          });
        }

        return items;
      },
    }),
    [openDetail, corporateTreeMenuItem, firstCallEnabled, openMove],
  );

  // ── Bulk actions ──────────────────────────────────────────────
  const bulkActions = React.useMemo<DataTableBulkAction<Row>[]>(
    () => [
      {
        id: 'view-detail',
        // Solo tiene sentido sobre una fila: con varias marcadas sale de la barra.
        scope: ['single'],
        label: 'Ver detalle',
        icon: Eye,
        disabled: (rows) => rows.length !== 1,
        onClick: (rows) => openDetail(rows[0].id),
      },
      {
        id: 'edit-account',
        // Solo tiene sentido sobre una fila: con varias marcadas sale de la barra.
        scope: ['single'],
        label: 'Editar empresa',
        icon: Pencil,
        disabled: (rows) => rows.length !== 1,
        onClick: (rows) => setEditingId(rows[0].id),
      },
      {
        // Rumbo en general (dueña 20-10): abre su panel «¿Qué hacemos?» con las empresas
        // marcadas, como el Rumbo de la pantalla: buscar contactos o preparar el primer contacto.
        id: 'rumbo',
        label: RUMBO_ACTION_LABELS.search,
        icon: RumboIcon,
        variant: 'ai',
        disabled: (rows) => rows.length === 0,
        onClick: (rows) => setRumboRows(rows),
      },
      {
        id: 'assign',
        label: 'Asignar a…',
        icon: UserPlus,
        disabled: (rows) => rows.length === 0,
        onClick: (rows) => setAssignRows(rows),
      },
      {
        // Propuesta 03-12: «Mover a…» › Estado (compartido) o Tus vistas (personal). No archiva.
        id: 'move-to',
        label: 'Mover a…',
        icon: Folder,
        disabled: (rows) => rows.length === 0,
        onClick: (rows) => openMove(rows, 'status'),
      },
      ...(selection.kind === 'status' || selection.kind === 'all'
        ? [
            {
              id: 'clear-sales-status',
              label: 'Quitar estado',
              icon: RotateCcw,
              disabled: (rows: Row[]) => !rows.some((r) => r.sales_status && !isHubSpotSalesStatus(r.sales_status)),
              onClick: async (rows: Row[]) => {
                const result = await clearAccountsSalesStatus(rows.map((r) => r.id));
                if (!result.success) {
                  toast.error(result.error);
                  return;
                }
                toast.success(
                  result.changed === 1 ? 'Volvió a la Lista de empresas' : `${result.changed} empresas volvieron a la Lista de empresas`,
                );
                announceAccountViewsChanged();
                dataTableRef.current?.clearSelection();
                router.refresh();
              },
            } satisfies DataTableBulkAction<Row>,
          ]
        : []),
      ...(selection.kind === 'view'
        ? [
            {
              id: 'remove-from-view',
              label: 'Quitar de la vista',
              icon: RotateCcw,
              disabled: (rows: Row[]) => rows.length === 0,
              onClick: async (rows: Row[]) => {
                const result = await removeAccountsFromViews(rows.map((r) => r.id));
                if (!result.success) {
                  toast.error(result.error);
                  return;
                }
                toast.success(result.moved === 1 ? 'Salió de tu vista' : `${result.moved} empresas salieron de tu vista`);
                announceAccountViewsChanged();
                dataTableRef.current?.clearSelection();
                router.refresh();
              },
            } satisfies DataTableBulkAction<Row>,
          ]
        : []),
      {
        id: 'open-websites',
        label: 'Abrir sitios web',
        icon: ExternalLink,
        disabled: (rows) => !rows.some((r) => r.domain),
        onClick: (rows) => {
          rows.forEach((r) => {
            if (r.domain) {
              window.open(`https://${r.domain}`, '_blank', 'noopener,noreferrer');
            }
          });
        },
      },
      {
        id: 'archive-accounts',
        label: 'Archivar',
        icon: Archive,
        variant: 'destructive',
        countInLabel: true,
        disabled: (rows) => rows.length === 0,
        confirm: {
          title: 'Archivar empresas',
          description: (rows) =>
            rows.length === 1
              ? `«${rows[0].name}» sale del listado y del pipeline activo. Queda registrado en auditoría y se puede restaurar desde el buscador.`
              : `${rows.length} empresas salen del listado y del pipeline activo. Queda registrado en auditoría y se pueden restaurar desde el buscador.`,
          confirmLabel: 'Archivar',
        },
        onClick: async (rows) => {
          const result = await archiveAccounts(rows.map((r) => r.id));
          if (!result.success) {
            toast.error(result.error);
            return;
          }
          toast.success(
            result.archived === 1 ? 'Empresa archivada' : `${result.archived} empresas archivadas`,
          );
          dataTableRef.current?.clearSelection();
          router.refresh();
        },
      } satisfies DataTableBulkAction<Row>,
    ],
    [openDetail, router, openMove, selection.kind],
  );

  // ── Vista de lista ────────────────────────────────────────────
  const renderListItem = React.useCallback(
    (row: Row, state: DataTableListRowState) => (
      <ListItem
        selected={state.selected}
        leading={state.checkbox}
        title={<RowTitleButton onClick={() => openDetail(row.id)}>{row.name}</RowTitleButton>}
        description={
          [countryName(row.country_code), row.industry, row.domain].filter(Boolean).join(' · ') ||
          'Sin país, industria ni dominio'
        }
        meta={
          <NextStepBadge step={nextStepOf(row)} />
        }
        actions={state.menu}
      />
    ),
    [openDetail],
  );

  // ── Vacíos: cada uno dice por qué no hay filas y qué hacer ────
  // Sin `emptyState`, la tabla pone su propio aviso de «nada coincide con
  // estos filtros» junto a los chips, que ya traen «Limpiar todo».
  let emptyState: React.ReactNode;
  if (accounts.length === 0 && selection.kind !== 'main') {
    emptyState = (
      <EmptyState
        variant="plain"
        icon={Folder}
        title={selection.kind === 'view' ? 'Esta vista está vacía' : 'No hay empresas aquí'}
        description={
          selection.kind === 'view'
            ? 'Marca empresas en la Lista de empresas y usa «Mover a… › Tus vistas» para traerlas.'
            : 'Cuando marques una empresa con este estado («Mover a… › Estado» o desde su ficha), aparece aquí.'
        }
      />
    );
  } else if (accounts.length === 0) {
    emptyState = (
      <EmptyState
        variant="plain"
        icon={Building2}
        title="Todavía no hay empresas"
        description="Pídele empresas a Rumbo o agrega una a mano desde las acciones de la pantalla. Las que apruebes en «Por revisar» también llegan aquí."
      />
    );
  } else if (quick.rows.length === 0 && quick.activeLabel) {
    emptyState = (
      <QuickFilterEmptyState
        icon={Building2}
        filterLabel={quick.activeLabel}
        noun="empresas"
        onClear={quick.clear}
      />
    );
  }

  return (
    <>
      {corporateTree.panel}
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        {selection.kind === 'main' && outsideMainCount > 0 ? (
          <p className="flex shrink-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-testid="accounts-outside-main">
            <Folder className="size-3.5" aria-hidden />
            {outsideMainCount === 1 ? '1 empresa está en otras vistas' : `${outsideMainCount} empresas están en otras vistas`}
            {' · '}
            <Link href={ACCOUNTS_ALL_HREF} className="font-medium text-primary hover:underline">
              Ver todas
            </Link>
          </p>
        ) : null}
        {accounts.length > 0 && !isWide && (
          <QuickFilterStrip
            {...quickFilterGroup}
            icon={Building2}
            total={quick.total}
            noun={['empresa', 'empresas']}
            className="shrink-0"
          />
        )}

        <DataTable
          ref={dataTableRef}
          tableId="accounts"
          noun="empresas"
          columnObject={COMPANY_GROUP}
          nounGender="f"
          getRowLabel={(row) => row.name}
          columns={columns}
          data={quick.rows}
          getRowId={(row) => row.id}
          title={
            quick.activeLabel
              ? `${selection.kind === 'main' ? 'Empresas' : listTitle ?? 'Empresas'} · ${quick.activeLabel}`
              : selection.kind === 'main'
                ? 'Listado de empresas'
                : listTitle ?? 'Listado de empresas'
          }
          count={quick.rows.length}
          actions={accounts.length > 0 && isWide ? <QuickFilterChips {...quickFilterGroup} /> : undefined}
          enableRowSelection
          contextMenu={contextMenu}
          bulkActions={bulkActions}
          enableColumnReorder
          initialPageSize={20}
          fillHeight
          onRowClick={(row) => openDetail(row.id)}
          rowClickable
          renderListItem={renderListItem}
          emptyState={emptyState}
        />
      </div>

      {/* Edit drawer */}
      {editingId && (
        <AccountEditDrawer
          accountId={editingId}
          users={users}
          open={!!editingId}
          onOpenChange={(v) => !v && setEditingId(null)}
        />
      )}

      <ArchiveAccountDialog
        accountId={archivingId}
        onClose={() => setArchivingId(null)}
        onArchived={() => router.refresh()}
      />

      {/* Account detail sheet. Bryan 01-12: Rumbo (buscar contactos y primer contacto) se abre
          AL LADO de la ficha, que sigue abierta y usable; cerrar la ficha no cierra Rumbo. */}
      <AccountDetailSheet
        accountId={detailAccountId}
        open={detailOpen}
        initialTab={detailTab}
        agentPanelOpen={rumboPanelOpen}
        onClose={() => {
          setDetailOpen(false);
          setDetailAccountId(null);
        }}
        onRequestEnrich={(company) => {
          if (!besideFits) {
            setDetailOpen(false);
            setDetailAccountId(null);
          }
          setRumboOrigin(null);
          setEnrichCompany(company);
        }}
        onRequestFirstContact={(request) => {
          if (!besideFits) {
            setDetailOpen(false);
            setDetailAccountId(null);
          }
          setFirstContact({ kind: 'request', request });
        }}
      />

      {/* Empresa de HubSpot en modo consulta: la misma ficha; trabajarla la trae a SellUp. */}
      <HubSpotCompanyPreviewSheet
        hubspotCompanyId={hubspotPreviewId}
        open={hubspotPreviewId !== null}
        onClose={() => setHubspotPreviewId(null)}
        onOpenHubSpotCompany={setHubspotPreviewId}
        firstContactAvailable={firstCallEnabled}
        agentPanelOpen={rumboPanelOpen}
        onOpenAccount={(accountId, tab) => {
          setHubspotPreviewId(null);
          openDetail(accountId, tab);
        }}
        onRequestEnrich={(company) => {
          if (!besideFits) setHubspotPreviewId(null);
          setRumboOrigin(null);
          setEnrichCompany(company);
        }}
        onRequestFirstContact={(accountId) => {
          if (!besideFits) setHubspotPreviewId(null);
          setFirstContact({ kind: 'account', accountId });
        }}
      />

      {/* Agente 3 · Primer contacto */}
      <FirstContactPanelHost
        target={firstContact}
        besideDetail={besideFits}
        onClose={closeFirstContact}
        onDone={() => router.refresh()}
        onViewResult={(id) => openDetail(id, FIRST_CALL_TAB_ID)}
      />

      {/* Rumbo desde la barra: «¿Qué hacemos?» con las empresas marcadas. */}
      <AccountsAgentChooser
        open={rumboRows.length > 0}
        onOpenChange={(v) => !v && setRumboRows([])}
        prospect="none"
        firstContactAvailable={firstCallEnabled && rumboRows.length === 1 && rumboRows[0].pipeline_status !== 'archived'}
        companies={rumboRows}
        selection={chooserSelection}
        onChoose={(flow) => {
          const rows = rumboRows;
          setRumboRows([]);
          if (flow !== 'contacts' && flow !== 'first-contact' && flow !== 'prospect') {
            openRumboProcess(flow, rows);
            return;
          }
          setRumboOrigin(rows);
          if (flow === 'first-contact' && rows.length === 1) {
            setFirstContact({ kind: 'account', accountId: rows[0].id });
            return;
          }
          if (rows.length === 1) {
            const row = rows[0];
            setEnrichCompany({ name: row.name, domain: row.domain, country: row.country, countryCode: row.country_code, sellupAccountId: row.id });
            return;
          }
          // 2.5 — sólo las empresas en las que su rol le permite buscar contactos (el servidor
          // lo vuelve a revisar empresa por empresa al lanzar).
          const allowed = contactAccessFor(rows);
          const allowedRows = allowed ? rows.filter((row) => allowed.has(row.id)) : rows;
          if (allowedRows.length === 0) {
            toast.info('No puedes buscar contactos en ninguna de las empresas marcadas.');
            return;
          }
          setBulkEnrichAccounts(allowedRows);
          setBulkEnrichOpen(true);
        }}
      />

      {/* Contact enrichment sidepanel (Agente 2A) */}
      <ContactEnrichmentDrawer
        open={!!enrichCompany}
        besideDetail={besideFits}
        onOpenChange={(v) => {
          if (v) return;
          setEnrichCompany(null);
          setRumboOrigin(null);
        }}
        preloadedCompany={enrichCompany}
        onBack={
          rumboOrigin
            ? () => {
                setEnrichCompany(null);
                setRumboRows(rumboOrigin);
                setRumboOrigin(null);
              }
            : undefined
        }
      />

      <MoveAccountsDrawer
        open={moveRows.length > 0}
        onOpenChange={(open) => !open && setMoveRows([])}
        accounts={moveRows}
        initialSection={moveSection}
        onMoved={() => {
          dataTableRef.current?.clearSelection();
          router.refresh();
        }}
      />

      <AssignOwnerDrawer
        open={assignRows.length > 0}
        onOpenChange={(open) => !open && setAssignRows([])}
        kind="accounts"
        items={assignRows.map((r) => ({ id: r.id, name: r.name, currentOwnerId: r.owner_id }))}
        users={users}
        currentUserId={scopeFilterOptions?.currentUserId}
        onAssign={assignAccountsToUser}
        onAssigned={() => {
          dataTableRef.current?.clearSelection();
          router.refresh();
        }}
      />

      {/* Bulk enrichment drawer (Agente 2A · 17A.10G) */}
      <BulkContactEnrichmentDrawer
        open={bulkEnrichOpen}
        onOpenChange={setBulkEnrichOpen}
        selectedAccounts={bulkEnrichAccounts.map((r) => ({
          id: r.id,
          name: r.name,
          domain: r.domain,
          country_code: r.country_code,
        }))}
        onCompleted={() => setBulkEnrichAccounts([])}
      />
    </>
  );
}
